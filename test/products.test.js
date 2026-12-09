import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, setSetting } from '../src/database.js';
import { listProducts, setProductCost, importCosts, exportCosts, parseCsv, parseMoney } from '../src/products.js';
import { profitByDay } from '../src/profit.js';

function store() {
  const db = openDatabase();
  setSetting(db, 'payment_fee_percent', 0);
  setSetting(db, 'payment_fee_fixed_cents', 0);
  db.prepare(`INSERT INTO products (id, title, sku, unit_cost_cents) VALUES
    (1, 'Shirt', 'SH-1', 0), (2, 'Cap', 'CAP', 300), (3, 'Mug', NULL, 0)`).run();
  db.prepare("INSERT INTO orders (id, date, tax_region, prices_include_tax) VALUES (1, '2026-12-01', 'NL', 1)").run();
  db.prepare('INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents) VALUES (1, 1, 2, 1210), (1, 2, 1, 1210)').run();
  return db;
}

test('list: sold products without a cost', () => {
  const r = listProducts(store(), { filter: 'missing' });
  assert.deepEqual(r.products.map((p) => p.title), ['Shirt']);
  assert.deepEqual(r.counts, { products: 3, sold: 2, soldWithoutCost: 1 });
  assert.equal(listProducts(store(), { filter: 'all', q: 'mug' }).products.length, 1);
});

test('manual cost wins over Shopify cost and is used in profit', () => {
  const db = store();
  assert.equal(profitByDay(db, '2026-12-01', '2026-12-01').total.cogs, 300);
  setProductCost(db, 1, 450);
  setProductCost(db, 2, 100);            // overrides Shopify's 3,00
  assert.equal(profitByDay(db, '2026-12-01', '2026-12-01').total.cogs, 2 * 450 + 100);
  setProductCost(db, 2, null);           // back to Shopify cost
  assert.equal(profitByDay(db, '2026-12-01', '2026-12-01').total.cogs, 2 * 450 + 300);
  assert.throws(() => setProductCost(db, 1, -5));
  assert.throws(() => setProductCost(db, 99, 100));
});

test('money and CSV parsing (Excel with ; and decimal comma)', () => {
  assert.equal(parseMoney('12,50'), 1250);
  assert.equal(parseMoney('12.50'), 1250);
  assert.equal(parseMoney('€ 1.234,50'), 123450);
  assert.equal(parseMoney('1,234.50'), 123450);
  assert.equal(parseMoney(''), null);
  assert.deepEqual(parseCsv('﻿sku;title;cost\r\nSH-1;"Shirt; blue";4,50\r\n'), [['sku', 'title', 'cost'], ['SH-1', 'Shirt; blue', '4,50']]);
  assert.deepEqual(parseCsv('a,b\n"say ""hi""",2'), [['a', 'b'], ['say "hi"', '2']]);
});

test('import matches on SKU, then on title', () => {
  const db = store();
  const r = importCosts(db, 'SKU;Title;Cost\nSH-1;;4,50\n;Mug;2.00\nNOPE;Unknown;1\nCAP;Cap;\n');
  assert.deepEqual(r, { updated: 2, skipped: 1, notFound: ['NOPE'] });
  const costs = db.prepare('SELECT id, manual_cost_cents FROM products ORDER BY id').all().map((p) => p.manual_cost_cents);
  assert.deepEqual(costs, [450, null, 200]);
  assert.throws(() => importCosts(db, 'foo,bar\n1,2'));
});

test('export gives a list that can be imported again', () => {
  const db = store();
  setProductCost(db, 1, 450);
  const csv = exportCosts(db);
  assert.equal(csv.split('\n')[0], 'sku,title,cost,units_sold');
  assert.match(csv, /SH-1,Shirt,4\.50,2/);
  const db2 = store();
  importCosts(db2, csv);
  assert.equal(db2.prepare('SELECT manual_cost_cents FROM products WHERE id = 1').get().manual_cost_cents, 450);
});
