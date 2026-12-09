import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { getSettings, setSetting, listTaxRates, updateTaxRate } from './database.js';
import { profitByDay, profitByProduct, listOrders } from './profit.js';
import { listProducts, setProductCost, importCosts, exportCosts } from './products.js';
import { listCampaigns, linkCampaign, productGroups } from './campaigns.js';
import { exchangeRate } from './fx.js';

const PUBLIC = new URL('../public/', import.meta.url);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

async function readBody(req, maxBytes = 10_000_000) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > maxBytes) throw new Error('File is too large');
  }
  return raw;
}

async function readJson(req) {
  const raw = await readBody(req);
  return raw ? JSON.parse(raw) : {};
}

// sync: optional async function that pulls data from Shopify/Meta (see src/sync-all.js).
// connections: which sources are configured, e.g. { shopify: 'my-store', meta: true } (never secrets).
export function createApp(db, { sync, connections = {}, fetchFn } = {}) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;

      if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
        return send(res, 200, await readFile(new URL('index.html', PUBLIC)), 'text/html; charset=utf-8');
      }

      if (req.method === 'GET' && path === '/api/report') {
        const from = url.searchParams.get('from');
        const to = url.searchParams.get('to');
        if (!DATE.test(from ?? '') || !DATE.test(to ?? '') || from > to) {
          return send(res, 400, { error: 'Use ?from=YYYY-MM-DD&to=YYYY-MM-DD' });
        }
        return send(res, 200, { byDay: profitByDay(db, from, to), byProduct: profitByProduct(db, from, to) });
      }

      if (req.method === 'GET' && path === '/api/orders') {
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        if (!DATE.test(from ?? '') || !DATE.test(to ?? '')) return send(res, 400, { error: 'Use ?from=YYYY-MM-DD&to=YYYY-MM-DD' });
        return send(res, 200, listOrders(db, from, to));
      }

      if (req.method === 'GET' && path === '/api/connections') {
        const count = (sql) => db.prepare(sql).get().n;
        return send(res, 200, {
          shopify: { connected: !!connections.shopify, store: connections.shopify || null,
            products: count('SELECT COUNT(*) AS n FROM products WHERE shopify_id IS NOT NULL'),
            orders: count('SELECT COUNT(*) AS n FROM orders WHERE shopify_id IS NOT NULL') },
          meta: { connected: !!connections.meta,
            campaigns: count("SELECT COUNT(DISTINCT external_campaign_id) AS n FROM ad_spend WHERE platform = 'meta'") },
          lastSyncAt: getSettings(db).last_sync_at || null,
        });
      }

      if (req.method === 'GET' && path === '/api/tax-rates') return send(res, 200, listTaxRates(db));

      const taxMatch = path.match(/^\/api\/tax-rates\/([A-Z]{2}(?:-[A-Z]{2})?)$/);
      if (req.method === 'PUT' && taxMatch) {
        return send(res, 200, updateTaxRate(db, taxMatch[1], await readJson(req)));
      }

      if (req.method === 'GET' && path === '/api/products') {
        return send(res, 200, listProducts(db, {
          q: url.searchParams.get('q') ?? '',
          filter: url.searchParams.get('filter') ?? 'missing',
          limit: Math.min(Number(url.searchParams.get('limit')) || 200, 1000),
        }));
      }
      const productMatch = path.match(/^\/api\/products\/(\d+)$/);
      if (req.method === 'PUT' && productMatch) {
        const { cost_cents } = await readJson(req);
        return send(res, 200, setProductCost(db, Number(productMatch[1]), cost_cents ?? null));
      }
      if (req.method === 'POST' && path === '/api/products/import-costs') {
        return send(res, 200, importCosts(db, await readBody(req)));
      }
      if (req.method === 'GET' && path === '/api/products/export-costs') {
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="openprofit-costs.csv"' });
        return res.end(exportCosts(db));
      }

      if (req.method === 'GET' && path === '/api/product-groups') return send(res, 200, productGroups(db));
      if (req.method === 'GET' && path === '/api/campaigns') {
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        if (!DATE.test(from ?? '') || !DATE.test(to ?? '')) return send(res, 400, { error: 'Use ?from=YYYY-MM-DD&to=YYYY-MM-DD' });
        return send(res, 200, listCampaigns(db, from, to));
      }
      const campaignMatch = path.match(/^\/api\/campaigns\/([a-z]+)\/([^/]+)$/);
      if (req.method === 'PUT' && campaignMatch) {
        const { product_group } = await readJson(req);
        return send(res, 200, linkCampaign(db, campaignMatch[1], decodeURIComponent(campaignMatch[2]), product_group ?? null));
      }

      if (req.method === 'GET' && path === '/api/settings') return send(res, 200, getSettings(db));
      if (req.method === 'GET' && path === '/api/fx') return send(res, 200, await exchangeRate(db, fetchFn ? { fetchFn } : {}));
      if (req.method === 'PUT' && path === '/api/settings') {
        for (const [k, v] of Object.entries(await readJson(req))) setSetting(db, k, v);
        return send(res, 200, getSettings(db));
      }

      if (req.method === 'GET' && path === '/api/fixed-costs') {
        return send(res, 200, db.prepare('SELECT * FROM fixed_costs ORDER BY name').all());
      }
      if (req.method === 'POST' && path === '/api/fixed-costs') {
        const { name, monthly_cents } = await readJson(req);
        if (!name || !Number.isInteger(monthly_cents) || monthly_cents < 0) return send(res, 400, { error: 'name and monthly_cents required' });
        db.prepare('INSERT INTO fixed_costs (name, monthly_cents) VALUES (?, ?)').run(name, monthly_cents);
        return send(res, 201, { ok: true });
      }
      const fixedMatch = path.match(/^\/api\/fixed-costs\/(\d+)$/);
      if (req.method === 'DELETE' && fixedMatch) {
        db.prepare('DELETE FROM fixed_costs WHERE id = ?').run(Number(fixedMatch[1]));
        return send(res, 200, { ok: true });
      }

      if (req.method === 'POST' && path === '/api/sync') {
        if (!sync) return send(res, 400, { error: 'Nothing is connected yet. Fill in .env first (see README).' });
        const result = await sync();
        setSetting(db, 'last_sync_at', new Date().toISOString());
        return send(res, 200, result);
      }

      send(res, 404, { error: 'Not found' });
    } catch (err) {
      send(res, 400, { error: err.message });
    }
  });
}
