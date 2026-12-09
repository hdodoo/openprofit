import { getSettings, listTaxRates } from './database.js';

// ---------- helpers ----------

export function datesBetween(from, to) {
  const out = [];
  const d = new Date(from + 'T00:00:00Z');
  const end = new Date(to + 'T00:00:00Z');
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function daysInMonth(date) {
  const [y, m] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

const ratio = (a, b) => (b ? a / b : null);

// Which tax rate applies to an order?
// - The rate of the order's region, if the user marked that region as "I sell here".
// - Otherwise the rate of the home region (e.g. small sellers under the EU OSS threshold
//   charge their own country's VAT everywhere in the EU).
export function makeTaxLookup(db) {
  const settings = getSettings(db);
  const rates = new Map(listTaxRates(db).map((r) => [r.region, r]));
  const home = rates.get(settings.home_region);
  return (region) => {
    const r = rates.get(region);
    if (r && r.selling) return { rate: r.rate, fallback: false };
    return { rate: home ? home.rate : 0, fallback: true };
  };
}

// Splits an amount into "what the customer paid" and "your revenue without tax".
function splitTax(cents, ratePct, pricesIncludeTax) {
  const f = 1 + ratePct / 100;
  return pricesIncludeTax
    ? { charged: cents, net: cents / f }
    : { charged: cents * f, net: cents };
}

function loadOrders(db, from, to) {
  const orders = db.prepare('SELECT * FROM orders WHERE date BETWEEN ? AND ? ORDER BY date').all(from, to);
  const items = db.prepare(`
    SELECT i.*, COALESCE(p.manual_cost_cents, p.unit_cost_cents, 0) AS unit_cost_cents, p.title AS product_title
    FROM order_items i LEFT JOIN products p ON p.id = i.product_id
    WHERE i.order_id IN (SELECT id FROM orders WHERE date BETWEEN ? AND ?)
  `).all(from, to);
  const byOrder = new Map(orders.map((o) => [o.id, { ...o, items: [] }]));
  for (const it of items) byOrder.get(it.order_id).items.push(it);
  return [...byOrder.values()];
}

// Profit numbers for one order (all in cents, rounded).
// Do this order's prices include tax? Shopify says so per order, but a store that does not
// collect tax in Shopify still owes VAT in the EU, so the user can override it in Settings.
function includesTax(order, s) {
  if (s.pricesIncludeTax === 'yes') return true;
  if (s.pricesIncludeTax === 'no') return false;
  return !!order.prices_include_tax;
}

function orderNumbers(order, taxFor, s) {
  const { rate, fallback } = taxFor(order.tax_region);
  const itemsGross = order.items.reduce((sum, i) => sum + i.quantity * i.unit_price_cents, 0);
  const goods = splitTax(itemsGross + order.shipping_charged_cents, rate, includesTax(order, s));
  const refundNet = order.refunded_cents / (1 + rate / 100);

  const revenue = Math.round(goods.net - refundNet);
  return {
    fallback,
    charged: Math.round(goods.charged),
    revenue,
    tax: Math.round(goods.charged - goods.net) - Math.round(order.refunded_cents - refundNet),
    cogs: order.items.reduce((sum, i) => sum + i.quantity * i.unit_cost_cents, 0),
    shipping: s.shippingPerOrder,
    paymentFees: Math.round(goods.charged * s.feePercent / 100) + s.feeFixed,
  };
}

function numericSettings(db) {
  const s = getSettings(db);
  return {
    currency: s.currency,
    feePercent: Number(s.payment_fee_percent) || 0,
    feeFixed: Number(s.payment_fee_fixed_cents) || 0,
    shippingPerOrder: Number(s.shipping_cost_per_order_cents) || 0,
    pricesIncludeTax: s.prices_include_tax,
  };
}

// ---------- profit per day (whole store) ----------

export function profitByDay(db, from, to) {
  const s = numericSettings(db);
  const taxFor = makeTaxLookup(db);
  const days = new Map(datesBetween(from, to).map((date) => [date, {
    date, orders: 0, charged: 0, revenue: 0, tax: 0, cogs: 0, shipping: 0, paymentFees: 0, adSpend: 0, fixedCosts: 0,
  }]));
  let fallbackOrders = 0;

  for (const order of loadOrders(db, from, to)) {
    const n = orderNumbers(order, taxFor, s);
    const d = days.get(order.date);
    d.orders += 1;
    for (const k of ['charged', 'revenue', 'tax', 'cogs', 'shipping', 'paymentFees']) d[k] += n[k];
    if (n.fallback) fallbackOrders += 1;
  }

  for (const r of db.prepare('SELECT date, SUM(amount_cents) AS total FROM ad_spend WHERE date BETWEEN ? AND ? GROUP BY date').all(from, to)) {
    days.get(r.date).adSpend = r.total;
  }

  const monthlyFixed = db.prepare('SELECT COALESCE(SUM(monthly_cents), 0) AS t FROM fixed_costs').get().t;
  for (const d of days.values()) d.fixedCosts = Math.round(monthlyFixed / daysInMonth(d.date));

  const list = [...days.values()].map(finish);
  const total = finish(sumRows(list, ['orders', 'charged', 'revenue', 'tax', 'cogs', 'shipping', 'paymentFees', 'adSpend', 'fixedCosts']));
  return { currency: s.currency, days: list, total, fallbackOrders };
}

function finish(d) {
  d.profit = d.revenue - d.cogs - d.shipping - d.paymentFees - d.adSpend - d.fixedCosts;
  d.margin = ratio(d.profit, d.revenue);
  d.roas = ratio(d.charged, d.adSpend);
  return d;
}

function sumRows(rows, keys) {
  return Object.fromEntries(keys.map((k) => [k, rows.reduce((sum, r) => sum + r[k], 0)]));
}

// ---------- profit per product ----------
// Product profit = revenue - COGS - payment fee (% part) - ad spend linked to that product.
// Fixed costs, shipping costs and refunds belong to the whole store and are not included here.

// All sizes/colours of one Shopify product form one "product group".
export const groupKey = (p) => p.group_id ?? `p${p.id}`;

export function profitByProduct(db, from, to) {
  const s = numericSettings(db);
  const taxFor = makeTaxLookup(db);
  const groupOf = new Map();   // product id -> group key
  const products = new Map();  // group key -> numbers
  for (const p of db.prepare('SELECT id, title, group_id, group_title FROM products').all()) {
    const key = groupKey(p);
    groupOf.set(p.id, key);
    if (!products.has(key)) products.set(key, {
      key, product: p.group_title ?? p.title, units: 0, charged: 0, revenue: 0, cogs: 0, paymentFees: 0, adSpend: 0,
    });
  }

  for (const order of loadOrders(db, from, to)) {
    const { rate } = taxFor(order.tax_region);
    for (const i of order.items) {
      const p = products.get(groupOf.get(i.product_id));
      if (!p) continue;
      const split = splitTax(i.quantity * i.unit_price_cents, rate, includesTax(order, s));
      p.units += i.quantity;
      p.charged += split.charged;
      p.revenue += split.net;
      p.cogs += i.quantity * i.unit_cost_cents;
      if (!i.unit_cost_cents) p.missingCost = true;
      p.paymentFees += split.charged * s.feePercent / 100;
    }
  }

  // Ad spend goes to a product via a campaign link (synced ads) or a direct product_id (manual entries).
  let unassignedAdSpend = 0;
  const ads = db.prepare(`
    SELECT a.amount_cents, l.product_group, a.product_id
    FROM ad_spend a
    LEFT JOIN campaign_links l ON l.platform = a.platform AND l.campaign_id = a.external_campaign_id
    WHERE a.date BETWEEN ? AND ?
  `).all(from, to);
  for (const a of ads) {
    const key = a.product_group ?? (a.product_id != null ? groupOf.get(a.product_id) : undefined);
    const p = key && products.get(key);
    if (p) p.adSpend += a.amount_cents;
    else unassignedAdSpend += a.amount_cents;
  }

  const list = [...products.values()].filter((p) => p.units > 0 || p.adSpend > 0).map((p) => {
    for (const k of ['charged', 'revenue', 'paymentFees']) p[k] = Math.round(p[k]);
    p.profit = p.revenue - p.cogs - p.paymentFees - p.adSpend;
    p.margin = ratio(p.profit, p.revenue);
    p.roas = ratio(p.charged, p.adSpend);
    return p;
  }).sort((a, b) => b.profit - a.profit);

  const total = sumRows(list, ['units', 'charged', 'revenue', 'cogs', 'paymentFees', 'adSpend', 'profit']);
  total.margin = ratio(total.profit, total.revenue);
  total.roas = ratio(total.charged, total.adSpend);
  const missingCost = list.filter((p) => p.missingCost).length;
  return { currency: s.currency, products: list, total, unassignedAdSpend, missingCost };
}

// ---------- orders ----------
// Per order: what the customer paid, your revenue, and profit before ads and fixed costs.
export function listOrders(db, from, to) {
  const s = numericSettings(db);
  const taxFor = makeTaxLookup(db);
  return loadOrders(db, from, to).map((o) => {
    const n = orderNumbers(o, taxFor, s);
    return {
      id: o.id, name: o.name ?? `#${o.id}`, date: o.date, region: o.tax_region, taxFallback: n.fallback,
      units: o.items.reduce((sum, i) => sum + i.quantity, 0),
      products: [...new Set(o.items.map((i) => i.product_title).filter(Boolean))],
      charged: n.charged, revenue: n.revenue, tax: n.tax, cogs: n.cogs, shipping: n.shipping, paymentFees: n.paymentFees,
      refunded: o.refunded_cents,
      profit: n.revenue - n.cogs - n.shipping - n.paymentFees,
    };
  }).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));
}
