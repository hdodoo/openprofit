// Fills a separate demo database with FAKE data and starts the app:  npm run demo
import { rmSync } from 'node:fs';
import { openDatabase, setSetting, updateTaxRate } from './database.js';
import { createApp } from './server.js';
import { datesBetween } from './profit.js';

const file = new URL('../data/demo.db', import.meta.url).pathname;
rmSync(file, { force: true });
const db = openDatabase(file);

setSetting(db, 'currency', 'EUR');
setSetting(db, 'home_region', 'NL');
setSetting(db, 'payment_fee_percent', 1.9);
setSetting(db, 'payment_fee_fixed_cents', 25);
setSetting(db, 'shipping_cost_per_order_cents', 695);
for (const r of ['NL', 'BE', 'DE']) updateTaxRate(db, r, { selling: true });

const products = [
  // title, cost, price (incl. VAT)
  ['Linen Shirt', 1450, 5995],
  ['Canvas Tote', 600, 2995],
  ['Ceramic Mug', 450, 1995],
];
const addProduct = db.prepare('INSERT INTO products (title, unit_cost_cents) VALUES (?, ?)');
for (const [title, cost] of products) addProduct.run(title, cost);
db.prepare("INSERT INTO fixed_costs (name, monthly_cents) VALUES ('Shopify plan', 3900), ('Apps', 6500), ('Virtual assistant', 40000)").run();

// Simple repeatable "random" numbers, so the demo looks the same every time
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (list) => list[Math.floor(rnd() * list.length)];

const addOrder = db.prepare('INSERT INTO orders (date, tax_region, prices_include_tax, shipping_charged_cents, refunded_cents) VALUES (?, ?, 1, ?, ?)');
const addItem = db.prepare('INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents) VALUES (?, ?, ?, ?)');
const addAd = db.prepare("INSERT INTO ad_spend (date, platform, campaign, amount_cents, external_campaign_id) VALUES (?, 'meta', ?, ?, ?)");

const today = new Date();
const start = new Date(today); start.setDate(today.getDate() - 13);
for (const date of datesBetween(start.toISOString().slice(0, 10), today.toISOString().slice(0, 10))) {
  const count = 4 + Math.floor(rnd() * 9);
  for (let i = 0; i < count; i++) {
    const p = 1 + Math.floor(rnd() * products.length);
    const qty = rnd() < 0.2 ? 2 : 1;
    const price = products[p - 1][2];
    const refund = rnd() < 0.08 ? price : 0;
    const { lastInsertRowid } = addOrder.run(date, pick(['NL', 'NL', 'NL', 'BE', 'DE', 'FR']), qty * price >= 5000 ? 0 : 495, refund);
    addItem.run(lastInsertRowid, p, qty, price);
  }
  addAd.run(date, 'Linen Shirt | Prospecting', 9000 + Math.floor(rnd() * 6000), 'demo-1');
  addAd.run(date, 'Canvas Tote | Testing', 4000 + Math.floor(rnd() * 3000), 'demo-2');
  addAd.run(date, 'Brand | Retargeting', 1500, 'demo-3');
}
// The shirt campaign is already linked; the tote campaign shows a suggestion in the Campaigns tab.
db.prepare("INSERT INTO campaign_links (platform, campaign_id, product_group) VALUES ('meta', 'demo-1', 'p1')").run();

const port = Number(process.env.PORT) || 3220;
createApp(db).listen(port, '127.0.0.1', () => {
  console.log(`OpenProfit DEMO (fake data) on http://localhost:${port}`);
});
