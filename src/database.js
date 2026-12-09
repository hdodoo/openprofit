import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_TAX_RATES } from './tax-rates.js';

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export const DEFAULT_SETTINGS = {
  currency: 'EUR',                    // the store's own currency (set by the Shopify sync)
  display_currency: 'EUR',            // the currency amounts are shown in ('store' = same as the store)
  fx_cache: '',                       // last exchange rate fetched (see src/fx.js)
  home_region: 'NL',                 // fallback tax region for orders from regions you did not select
  payment_fee_percent: '1.9',        // payment provider fee
  payment_fee_fixed_cents: '25',     // fixed fee per order
  shipping_cost_per_order_cents: '0', // what you pay the carrier per order
  prices_include_tax: 'shopify',      // 'shopify' = per order as Shopify reports it, 'yes' or 'no' = always
  last_sync_at: ''                    // when the last successful sync finished (ISO time)
};

// Opens (or creates) the database and makes sure all tables and defaults exist.
// Without a file name the database lives only in memory (used by the tests).
export function openDatabase(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(schema);
  migrate(db);

  const addRate = db.prepare(
    'INSERT OR IGNORE INTO tax_rates (region, name, area, default_rate, rate) VALUES (?, ?, ?, ?, ?)'
  );
  for (const r of DEFAULT_TAX_RATES) addRate.run(r.region, r.name, r.area, r.rate, r.rate);
  mergeUsStates(db);

  const addSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) addSetting.run(k, v);
  return db;
}

// Small upgrades for databases made by older versions.
function migrate(db) {
  const has = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  if (!has('products', 'manual_cost_cents')) db.exec('ALTER TABLE products ADD COLUMN manual_cost_cents INTEGER');
  if (!has('products', 'group_id')) db.exec('ALTER TABLE products ADD COLUMN group_id TEXT; ALTER TABLE products ADD COLUMN group_title TEXT;');
  if (!has('ad_spend', 'external_campaign_id')) db.exec('ALTER TABLE ad_spend ADD COLUMN external_campaign_id TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ad_spend_campaign_day
           ON ad_spend (platform, external_campaign_id, date) WHERE external_campaign_id IS NOT NULL`);
}

// Older versions had one tax row per US state. Now the US is one row:
// it is ticked if any state was ticked, and old orders point to 'US'.
function mergeUsStates(db) {
  const states = db.prepare("SELECT selling FROM tax_rates WHERE region LIKE 'US-%'").all();
  if (!states.length) return;
  if (states.some((r) => r.selling)) db.prepare("UPDATE tax_rates SET selling = 1 WHERE region = 'US'").run();
  db.exec("DELETE FROM tax_rates WHERE region LIKE 'US-%'; UPDATE orders SET tax_region = 'US' WHERE tax_region LIKE 'US-%';");
}

export function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export function setSetting(db, key, value) {
  if (!(key in DEFAULT_SETTINGS)) throw new Error(`Unknown setting: ${key}`);
  if (key === 'display_currency' && !/^(store|[A-Z]{3})$/.test(String(value))) throw new Error('Currency must be a 3-letter code');
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

export function listTaxRates(db) {
  return db.prepare('SELECT * FROM tax_rates ORDER BY area, name').all();
}

export function updateTaxRate(db, region, { rate, selling }) {
  const current = db.prepare('SELECT * FROM tax_rates WHERE region = ?').get(region);
  if (!current) throw new Error(`Unknown tax region: ${region}`);
  const newRate = rate === undefined ? current.rate : Number(rate);
  if (!Number.isFinite(newRate) || newRate < 0 || newRate > 100) throw new Error('Rate must be between 0 and 100');
  const newSelling = selling === undefined ? current.selling : selling ? 1 : 0;
  db.prepare('UPDATE tax_rates SET rate = ?, selling = ? WHERE region = ?').run(newRate, newSelling, region);
  return db.prepare('SELECT * FROM tax_rates WHERE region = ?').get(region);
}
