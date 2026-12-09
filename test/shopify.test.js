// Tests the Shopify sync with a fake Shopify (no internet, no real store).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, getSettings } from '../src/database.js';
import { ShopifyClient, syncShopify, taxRegion, localDate, shopifyConfigFromEnv } from '../src/shopify.js';

const page = (nodes) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
const money = (amount) => ({ shopMoney: { amount } });

const ORDERS = [
  { id: 'gid://shopify/Order/1', name: '#1001', createdAt: '2026-12-01T23:30:00Z', test: false, cancelledAt: null, taxesIncluded: true,
    shippingAddress: { countryCodeV2: 'NL', provinceCode: null },
    totalShippingPriceSet: money('4.95'), totalRefundedSet: money('0.00'),
    lineItems: { nodes: [{ quantity: 2, variant: { id: 'gid://shopify/ProductVariant/10' }, discountedUnitPriceAfterAllDiscountsSet: money('29.95') }] } },
  { id: 'gid://shopify/Order/2', name: '#1002', createdAt: '2026-12-02T10:00:00Z', test: false, cancelledAt: null, taxesIncluded: false,
    shippingAddress: { countryCodeV2: 'US', provinceCode: 'CA' },
    totalShippingPriceSet: money('0'), totalRefundedSet: money('10.00'),
    lineItems: { nodes: [{ quantity: 1, variant: { id: 'gid://shopify/ProductVariant/11' }, discountedUnitPriceAfterAllDiscountsSet: money('50.00') }] } },
  { id: 'gid://shopify/Order/3', name: '#1003', createdAt: '2026-12-02T11:00:00Z', test: true, cancelledAt: null, taxesIncluded: true,
    shippingAddress: null, totalShippingPriceSet: money('0'), totalRefundedSet: money('0'), lineItems: { nodes: [] } },
];

function fakeFetch({ denyAddress = false } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    if (url.endsWith('/admin/oauth/access_token')) return json({ access_token: 'tok', scope: 'read_orders,read_products', expires_in: 86399 });
    const { query } = JSON.parse(init.body);
    if (query.includes('shop {')) return json({ data: { shop: { currencyCode: 'EUR', ianaTimezone: 'Europe/Amsterdam' } } });
    if (query.includes('productVariants')) return json({ data: { productVariants: page([
      { id: 'gid://shopify/ProductVariant/10', sku: 'TEE-M', title: 'M', product: { id: 'gid://shopify/Product/1', title: 'T-shirt' }, inventoryItem: { unitCost: { amount: '8.50' } } },
      { id: 'gid://shopify/ProductVariant/11', sku: 'MUG', title: 'Default Title', product: { id: 'gid://shopify/Product/2', title: 'Mug' }, inventoryItem: { unitCost: null } },
    ]) } });
    if (query.includes('orders(')) {
      if (denyAddress && query.includes('shippingAddress')) return json({ errors: [{ message: 'Access denied for shippingAddress', extensions: { code: 'ACCESS_DENIED' } }] });
      return json({ data: { orders: page(ORDERS.map((o) => (query.includes('shippingAddress') ? o : { ...o, shippingAddress: undefined }))) } });
    }
    throw new Error('unexpected request');
  };
  fn.calls = calls;
  return fn;
}

const config = { shop: 'demo-store', clientId: 'id', clientSecret: 'secret', apiVersion: '2026-10' };

test('sync stores products, orders and tax regions', async () => {
  const db = openDatabase();
  const fetchFn = fakeFetch();
  const r = await syncShopify(db, new ShopifyClient(config, fetchFn), { now: new Date('2026-12-08T12:00:00Z') });

  assert.deepEqual(r, { products: 2, orders: 2, since: '2026-10-09', addressAccess: true });
  const products = db.prepare('SELECT title, sku, unit_cost_cents FROM products ORDER BY title').all().map((p) => ({ ...p }));
  assert.deepEqual(products, [
    { title: 'Mug', sku: 'MUG', unit_cost_cents: 0 },
    { title: 'T-shirt – M', sku: 'TEE-M', unit_cost_cents: 850 },
  ]);

  const orders = db.prepare('SELECT name, date, tax_region, prices_include_tax, shipping_charged_cents, refunded_cents FROM orders ORDER BY name').all().map((o) => ({ ...o }));
  assert.deepEqual(orders, [
    { name: '#1001', date: '2026-12-02', tax_region: 'NL', prices_include_tax: 1, shipping_charged_cents: 495, refunded_cents: 0 }, // 23:30 UTC = next day in Amsterdam
    { name: '#1002', date: '2026-12-02', tax_region: 'US', prices_include_tax: 0, shipping_charged_cents: 0, refunded_cents: 1000 },
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_items').get().n, 2);
  assert.equal(getSettings(db).currency, 'EUR');

  // Login request uses the client credentials grant and no secret ends up in the URL
  const login = fetchFn.calls[0];
  assert.equal(login.url, 'https://demo-store.myshopify.com/admin/oauth/access_token');
  assert.match(login.init.body, /grant_type=client_credentials/);
  assert.ok(!login.url.includes('secret'));
});

test('running the sync twice does not create duplicates', async () => {
  const db = openDatabase();
  const client = new ShopifyClient(config, fakeFetch());
  await syncShopify(db, client, { now: new Date('2026-12-08T12:00:00Z') });
  await syncShopify(db, client, { now: new Date('2026-12-08T12:00:00Z') });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_items').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM products').get().n, 2);
});

test('without access to the address, orders still sync (home country rate is used)', async () => {
  const db = openDatabase();
  const r = await syncShopify(db, new ShopifyClient(config, fakeFetch({ denyAddress: true })), { now: new Date('2026-12-08T12:00:00Z') });
  assert.equal(r.addressAccess, false);
  assert.equal(r.orders, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE tax_region IS NULL').get().n, 2);
});

test('helpers', () => {
  assert.equal(taxRegion({ countryCodeV2: 'US' }), 'US');
  assert.equal(taxRegion({ countryCodeV2: 'ES', provinceCode: 'M' }), 'ES');
  assert.equal(taxRegion(null), null);
  assert.equal(localDate('2026-12-01T23:30:00Z', 'Europe/Amsterdam'), '2026-12-02');
  assert.equal(shopifyConfigFromEnv({}), null);
  assert.equal(shopifyConfigFromEnv({ SHOPIFY_SHOP: 'https://my-store.myshopify.com', SHOPIFY_CLIENT_ID: 'a', SHOPIFY_CLIENT_SECRET: 'b' }).shop, 'my-store');
});

test('a cost entered in OpenProfit survives a new Shopify sync', async () => {
  const db = openDatabase();
  const client = new ShopifyClient(config, fakeFetch());
  await syncShopify(db, client, { now: new Date('2026-12-08T12:00:00Z') });
  db.prepare("UPDATE products SET manual_cost_cents = 999 WHERE sku = 'TEE-M'").run();
  await syncShopify(db, client, { now: new Date('2026-12-08T12:00:00Z') });
  const p = db.prepare("SELECT unit_cost_cents, manual_cost_cents FROM products WHERE sku = 'TEE-M'").get();
  assert.equal(p.unit_cost_cents, 850);
  assert.equal(p.manual_cost_cents, 999);
});
