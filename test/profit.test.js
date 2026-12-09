// Tests with small numbers that were calculated by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { openDatabase, setSetting, updateTaxRate } from '../src/database.js';
import { profitByDay, profitByProduct } from '../src/profit.js';

function store() {
  const db = openDatabase();
  setSetting(db, 'home_region', 'NL');
  setSetting(db, 'payment_fee_percent', 0);
  setSetting(db, 'payment_fee_fixed_cents', 0);
  setSetting(db, 'shipping_cost_per_order_cents', 0);
  updateTaxRate(db, 'NL', { selling: true }); // 21%
  db.prepare("INSERT INTO products (id, title, unit_cost_cents) VALUES (1, 'Shirt', 2000), (2, 'Cap', 500)").run();
  return db;
}

function addOrder(db, { id, date = '2026-12-01', region, incl = 1, shipping = 0, refunded = 0, items }) {
  db.prepare('INSERT INTO orders (id, date, tax_region, prices_include_tax, shipping_charged_cents, refunded_cents) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, date, region, incl, shipping, refunded);
  for (const [productId, qty, price] of items) {
    db.prepare('INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents) VALUES (?, ?, ?, ?)').run(id, productId, qty, price);
  }
}

test('Dutch order: 21% VAT is taken out of the price', () => {
  const db = store();
  addOrder(db, { id: 1, region: 'NL', items: [[1, 2, 6050]] }); // 121,00 incl. VAT
  const { total } = profitByDay(db, '2026-12-01', '2026-12-01');
  assert.equal(total.revenue, 10000);
  assert.equal(total.tax, 2100);
  assert.equal(total.cogs, 4000);
  assert.equal(total.profit, 6000);
});

test('Country not selected: falls back to the home country rate', () => {
  const db = store();
  addOrder(db, { id: 1, region: 'ES', items: [[1, 1, 12100]] });
  const r = profitByDay(db, '2026-12-01', '2026-12-01');
  assert.equal(r.total.revenue, 10000); // NL 21%, not ES
  assert.equal(r.fallbackOrders, 1);
});

test('Selected country uses its own (edited) rate', () => {
  const db = store();
  updateTaxRate(db, 'ES', { selling: true, rate: 10 });
  addOrder(db, { id: 1, region: 'ES', items: [[1, 1, 11000]] });
  const r = profitByDay(db, '2026-12-01', '2026-12-01');
  assert.equal(r.total.revenue, 10000);
  assert.equal(r.total.tax, 1000);
  assert.equal(r.fallbackOrders, 0);
});

test('US order: sales tax is added on top of the price', () => {
  const db = store();
  updateTaxRate(db, 'US', { selling: true, rate: 7.25 }); // your own average sales tax rate
  setSetting(db, 'payment_fee_percent', 1.9);
  setSetting(db, 'payment_fee_fixed_cents', 25);
  addOrder(db, { id: 1, region: 'US', incl: 0, items: [[2, 1, 10000]] });
  const { total } = profitByDay(db, '2026-12-01', '2026-12-01');
  assert.equal(total.revenue, 10000);
  assert.equal(total.charged, 10725);
  assert.equal(total.tax, 725);
  assert.equal(total.paymentFees, 204 + 25);         // 1.9% of 107,25 = 2,04 + 0,25
  assert.equal(total.profit, 10000 - 500 - 229);
});

test('Full day: refunds, shipping, fees, ads and fixed costs', () => {
  const db = store();
  setSetting(db, 'payment_fee_percent', 2);
  setSetting(db, 'payment_fee_fixed_cents', 30);
  setSetting(db, 'shipping_cost_per_order_cents', 400);
  db.prepare("INSERT INTO fixed_costs (name, monthly_cents) VALUES ('Plan', 31000)").run(); // December: 10,00/day
  // 1x Shirt 60,50 + 6,05 shipping (both incl. 21% VAT), refund 12,10
  addOrder(db, { id: 1, region: 'NL', shipping: 605, refunded: 1210, items: [[1, 1, 6050]] });
  db.prepare("INSERT INTO ad_spend (date, campaign, product_id, amount_cents) VALUES ('2026-12-01', 'Shirt', 1, 1500), ('2026-12-01', 'Broad', NULL, 500)").run();

  const { days, total } = profitByDay(db, '2026-12-01', '2026-12-02');
  // revenue: 66,55/1,21 = 55,00 - refund 12,10/1,21 = 10,00 -> 45,00
  assert.equal(days[0].revenue, 4500);
  assert.equal(days[0].paymentFees, 133 + 30);       // 2% of 66,55 = 1,33
  // 45 - 20 cogs - 4 shipping - 1,63 fees - 20 ads - 10 fixed = -10,63
  assert.equal(days[0].profit, -1063);
  assert.equal(days[1].profit, -1000);               // empty day: only fixed costs
  assert.equal(total.profit, -2063);
  assert.equal(total.roas, 6655 / 2000);
});

test('Profit per product and unassigned ad spend', () => {
  const db = store();
  addOrder(db, { id: 1, region: 'NL', items: [[1, 3, 6050], [2, 1, 1210]] });
  db.prepare("INSERT INTO ad_spend (date, campaign, product_id, amount_cents) VALUES ('2026-12-01', 'Shirt', 1, 3000), ('2026-12-01', 'Broad', NULL, 700)").run();
  const { products, unassignedAdSpend } = profitByProduct(db, '2026-12-01', '2026-12-01');
  const shirt = products.find((p) => p.product === 'Shirt');
  const cap = products.find((p) => p.product === 'Cap');
  assert.equal(shirt.units, 3);
  assert.equal(shirt.revenue, 15000);
  assert.equal(shirt.profit, 15000 - 6000 - 3000);
  assert.equal(cap.profit, 1000 - 500);
  assert.equal(unassignedAdSpend, 700);
});

test('Tax rate validation', () => {
  const db = store();
  assert.throws(() => updateTaxRate(db, 'NL', { rate: 150 }));
  assert.throws(() => updateTaxRate(db, 'XX', { rate: 10 }));
});

test('"Prices include tax" setting overrides what Shopify reports', () => {
  const db = store();
  addOrder(db, { id: 1, region: 'NL', incl: 0, items: [[1, 1, 12100]] }); // Shopify says: tax not included
  assert.equal(profitByDay(db, '2026-12-01', '2026-12-01').total.revenue, 12100);
  setSetting(db, 'prices_include_tax', 'yes');                            // EU store: VAT is inside the price
  assert.equal(profitByDay(db, '2026-12-01', '2026-12-01').total.revenue, 10000);
});

test('Products without sales are hidden; missing cost prices are counted', () => {
  const db = store();
  db.prepare("UPDATE products SET unit_cost_cents = 0 WHERE id = 1").run();
  addOrder(db, { id: 1, region: 'NL', items: [[1, 1, 12100]] });
  const r = profitByProduct(db, '2026-12-01', '2026-12-01');
  assert.deepEqual(r.products.map((p) => p.product), ['Shirt']);
  assert.equal(r.missingCost, 1);
});

test('List of orders with profit per order', async () => {
  const { listOrders } = await import('../src/profit.js');
  const db = store();
  setSetting(db, 'shipping_cost_per_order_cents', 400);
  addOrder(db, { id: 1, date: '2026-12-01', region: 'NL', items: [[1, 1, 6050]] });
  addOrder(db, { id: 2, date: '2026-12-02', region: 'NL', items: [[2, 2, 1210]] });
  const orders = listOrders(db, '2026-12-01', '2026-12-02');
  assert.deepEqual(orders.map((o) => o.id), [2, 1]);              // newest first
  assert.equal(orders[1].revenue, 5000);
  assert.equal(orders[1].profit, 5000 - 2000 - 400);
  assert.deepEqual(orders[0].products, ['Cap']);
  assert.equal(orders[0].units, 2);
});

test('Old databases: US state rows become one United States row', () => {
  const file = new URL('../data/test-us-merge.db', import.meta.url).pathname;
  rmSync(file, { force: true });
  let db = openDatabase(file);
  db.prepare("INSERT INTO tax_rates (region, name, area, default_rate, rate, selling) VALUES ('US-CA', 'California', 'United States', 7.25, 7.25, 1)").run();
  db.prepare("INSERT INTO orders (shopify_id, name, date, tax_region, prices_include_tax) VALUES ('o1', '#1', '2026-12-01', 'US-CA', 0)").run();
  db.close();
  db = openDatabase(file);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tax_rates WHERE region LIKE 'US-%'").get().n, 0);
  assert.equal(db.prepare("SELECT selling FROM tax_rates WHERE region = 'US'").get().selling, 1);
  assert.equal(db.prepare("SELECT tax_region FROM orders").get().tax_region, 'US');
  db.close();
  rmSync(file, { force: true });
});
