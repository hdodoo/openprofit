-- All money is stored in cents (integers) to avoid rounding errors.
-- Dates are text: 'YYYY-MM-DD'.

CREATE TABLE IF NOT EXISTS products (
  id               INTEGER PRIMARY KEY,
  shopify_id       TEXT UNIQUE,                 -- variant id from Shopify (empty for manual products)
  title            TEXT NOT NULL,
  sku              TEXT,
  unit_cost_cents  INTEGER NOT NULL DEFAULT 0,  -- cost per unit from Shopify ("Cost per item")
  manual_cost_cents INTEGER,                    -- cost per unit entered in OpenProfit; wins over Shopify
  group_id         TEXT,                        -- Shopify product id: all sizes/colours of one product
  group_title      TEXT                         -- Shopify product title
);

CREATE TABLE IF NOT EXISTS orders (
  id                      INTEGER PRIMARY KEY,
  shopify_id              TEXT UNIQUE,
  name                    TEXT,                       -- e.g. #1001
  date                    TEXT NOT NULL,
  tax_region              TEXT,                       -- country code (NL, ES) or US state (US-CA)
  prices_include_tax      INTEGER NOT NULL DEFAULT 1, -- 1 = prices include tax (EU), 0 = tax added on top (US)
  shipping_charged_cents  INTEGER NOT NULL DEFAULT 0, -- what the customer paid for shipping
  refunded_cents          INTEGER NOT NULL DEFAULT 0  -- refunded to the customer (incl. tax)
);

CREATE TABLE IF NOT EXISTS order_items (
  id                INTEGER PRIMARY KEY,
  order_id          INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id        INTEGER REFERENCES products(id),
  quantity          INTEGER NOT NULL,
  unit_price_cents  INTEGER NOT NULL   -- price per unit after discounts
);

CREATE TABLE IF NOT EXISTS ad_spend (
  id            INTEGER PRIMARY KEY,
  date          TEXT NOT NULL,
  platform      TEXT NOT NULL DEFAULT 'meta',
  campaign      TEXT NOT NULL,
  product_id    INTEGER REFERENCES products(id),  -- for manual entries; synced ads are linked via campaign_links
  amount_cents  INTEGER NOT NULL,
  external_campaign_id TEXT                       -- campaign id at the ad platform (e.g. Meta)
);

-- Which product does an ad campaign promote? product_group = products.group_id (or 'p<id>' for a single product)
CREATE TABLE IF NOT EXISTS campaign_links (
  platform       TEXT NOT NULL,
  campaign_id    TEXT NOT NULL,
  product_group  TEXT NOT NULL,
  PRIMARY KEY (platform, campaign_id)
);

CREATE TABLE IF NOT EXISTS fixed_costs (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL,          -- e.g. Shopify plan, apps, team
  monthly_cents  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tax_rates (
  region         TEXT PRIMARY KEY,       -- NL, ES, US-CA ...
  name           TEXT NOT NULL,
  area           TEXT NOT NULL,          -- EU, Europe (non-EU), United States
  default_rate   REAL NOT NULL,          -- researched standard rate (see src/tax-rates.js)
  rate           REAL NOT NULL,          -- the rate the user wants to use
  selling        INTEGER NOT NULL DEFAULT 0  -- 1 = "I sell here"
);

CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
