// Pulls products and orders from your own Shopify store into the local database.
//
// Authentication: an app created in the Shopify Dev Dashboard, installed on your own store.
// The app swaps its client ID + secret for an access token (client credentials grant).
// Tokens last 24 hours, so we simply ask for a fresh one when needed.
// Docs: https://shopify.dev/docs/apps/build/authentication-authorization/client-credentials-grant

import { setSetting } from './database.js';

export function shopifyConfigFromEnv(env = process.env) {
  const { SHOPIFY_SHOP, SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET } = env;
  if (!SHOPIFY_SHOP || !SHOPIFY_CLIENT_ID || !SHOPIFY_CLIENT_SECRET) return null;
  return {
    shop: SHOPIFY_SHOP.replace(/^https?:\/\//, '').replace(/\.myshopify\.com\/?$/, ''),
    clientId: SHOPIFY_CLIENT_ID,
    clientSecret: SHOPIFY_CLIENT_SECRET,
    apiVersion: env.SHOPIFY_API_VERSION || '2026-10',
  };
}

export class ShopifyClient {
  constructor(config, fetchFn = fetch) {
    this.config = config;
    this.fetch = fetchFn;
    this.base = `https://${config.shop}.myshopify.com`;
    this.token = null;
    this.tokenExpires = 0;
  }

  async accessToken() {
    if (this.token && Date.now() < this.tokenExpires) return this.token;
    const res = await this.fetch(`${this.base}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
      }).toString(),
    });
    if (!res.ok) throw new Error(`Shopify login failed (${res.status}). Check SHOPIFY_SHOP, client ID and secret, and that the app is installed on the store.`);
    const body = await res.json();
    this.token = body.access_token;
    this.tokenExpires = Date.now() + (body.expires_in - 300) * 1000; // renew 5 min early
    return this.token;
  }

  async graphql(query, variables = {}, attempt = 1) {
    const res = await this.fetch(`${this.base}/admin/api/${this.config.apiVersion}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': await this.accessToken() },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`Shopify API error (${res.status})`);
    const body = await res.json();
    const errors = body.errors ?? [];
    if (errors.some((e) => e.extensions?.code === 'THROTTLED') && attempt <= 5) {
      await new Promise((r) => setTimeout(r, 2000 * attempt));
      return this.graphql(query, variables, attempt + 1);
    }
    if (errors.length) {
      const err = new Error(errors.map((e) => e.message).join('; '));
      err.codes = errors.map((e) => e.extensions?.code);
      throw err;
    }
    return body.data;
  }

  // Runs a paginated query and returns all nodes of the connection at `field`.
  async all(query, field, variables = {}) {
    const nodes = [];
    let after = null;
    do {
      const data = await this.graphql(query, { ...variables, after });
      nodes.push(...data[field].nodes);
      after = data[field].pageInfo.hasNextPage ? data[field].pageInfo.endCursor : null;
    } while (after);
    return nodes;
  }
}

const SHOP_QUERY = `{ shop { currencyCode ianaTimezone } }`;

const VARIANTS_QUERY = `query ($after: String) {
  productVariants(first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { id sku title product { id title } inventoryItem { unitCost { amount } } }
  }
}`;

// Only amounts, products and the country are read: no names, emails or street addresses.
const ordersQuery = (withAddress) => `query ($after: String, $q: String) {
  orders(first: 50, after: $after, query: $q, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt test cancelledAt taxesIncluded
      ${withAddress ? 'shippingAddress { countryCodeV2 }' : ''}
      totalShippingPriceSet { shopMoney { amount } }
      totalRefundedSet { shopMoney { amount } }
      lineItems(first: 100) {
        nodes { quantity variant { id } discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } } }
      }
    }
  }
}`;

const cents = (amount) => Math.round(Number(amount ?? 0) * 100);

export function localDate(isoString, timeZone) {
  // 'en-CA' formats dates as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(isoString));
}

export function taxRegion(address) {
  if (!address?.countryCodeV2) return null;
  return address.countryCodeV2;
}

// Shopify read_orders only returns the last 60 days. Older orders need the read_all_orders scope.
export async function syncShopify(db, client, { days = 60, now = new Date() } = {}) {
  const { shop } = await client.graphql(SHOP_QUERY);
  setSetting(db, 'currency', shop.currencyCode);

  // ---- products (one row per variant, because cost can differ per variant) ----
  const variants = await client.all(VARIANTS_QUERY, 'productVariants');
  const upsertProduct = db.prepare(`
    INSERT INTO products (shopify_id, title, sku, unit_cost_cents, group_id, group_title) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(shopify_id) DO UPDATE SET title = excluded.title, sku = excluded.sku,
      group_id = excluded.group_id, group_title = excluded.group_title,
      unit_cost_cents = CASE WHEN ? THEN excluded.unit_cost_cents ELSE products.unit_cost_cents END
  `);

  // ---- orders ----
  const since = new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
  const vars = { q: `created_at:>=${since}` };
  let orders;
  let addressAccess = true;
  try {
    orders = await client.all(ordersQuery(true), 'orders', vars);
  } catch (err) {
    if (!err.codes?.includes('ACCESS_DENIED')) throw err;
    addressAccess = false; // no access to shipping address: home country rate will be used
    orders = await client.all(ordersQuery(false), 'orders', vars);
  }

  const upsertOrder = db.prepare(`
    INSERT INTO orders (shopify_id, name, date, tax_region, prices_include_tax, shipping_charged_cents, refunded_cents)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(shopify_id) DO UPDATE SET name = excluded.name, date = excluded.date, tax_region = excluded.tax_region,
      prices_include_tax = excluded.prices_include_tax, shipping_charged_cents = excluded.shipping_charged_cents,
      refunded_cents = excluded.refunded_cents
    RETURNING id
  `);
  const deleteOrder = db.prepare('DELETE FROM orders WHERE shopify_id = ?');
  const deleteItems = db.prepare('DELETE FROM order_items WHERE order_id = ?');
  const addItem = db.prepare('INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents) VALUES (?, ?, ?, ?)');
  const productIdFor = db.prepare('SELECT id FROM products WHERE shopify_id = ?');

  let synced = 0;
  db.exec('BEGIN');
  try {
    for (const v of variants) {
      const title = v.title === 'Default Title' ? v.product.title : `${v.product.title} – ${v.title}`;
      const cost = v.inventoryItem?.unitCost?.amount;
      upsertProduct.run(v.id, title, v.sku || null, cents(cost), v.product.id ?? null, v.product.title, cost != null ? 1 : 0);
    }
    for (const o of orders) {
      if (o.test || o.cancelledAt) { deleteOrder.run(o.id); continue; }
      const { id } = upsertOrder.get(
        o.id, o.name, localDate(o.createdAt, shop.ianaTimezone), taxRegion(o.shippingAddress),
        o.taxesIncluded ? 1 : 0, cents(o.totalShippingPriceSet?.shopMoney.amount), cents(o.totalRefundedSet?.shopMoney.amount),
      );
      deleteItems.run(id);
      for (const li of o.lineItems.nodes) {
        const product = li.variant ? productIdFor.get(li.variant.id) : null;
        addItem.run(id, product?.id ?? null, li.quantity, cents(li.discountedUnitPriceAfterAllDiscountsSet.shopMoney.amount));
      }
      synced++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { products: variants.length, orders: synced, since, addressAccess };
}
