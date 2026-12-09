import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/database.js';
import { MetaClient, syncMeta, metaConfigFromEnv } from '../src/meta.js';
import { listCampaigns, linkCampaign, suggestProduct, normalize } from '../src/campaigns.js';
import { profitByProduct } from '../src/profit.js';

const config = { token: 'SECRET-TOKEN', accountId: '123', apiVersion: 'v27.0' };

function fakeMeta({ error } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const json = (body) => ({ ok: !body.error, status: body.error ? 400 : 200, json: async () => body });
    if (error) return json({ error });
    const u = new URL(url);
    if (u.pathname === '/v27.0/act_123') return json({ name: 'My ads', currency: 'EUR' });
    if (u.pathname === '/v27.0/act_123/insights' && !u.searchParams.get('after')) return json({
      data: [
        { campaign_id: '111', campaign_name: 'Linen Shirt | Prospecting', spend: '12.34', date_start: '2026-12-01' },
        { campaign_id: '222', campaign_name: 'Brand | Retargeting', spend: '5.00', date_start: '2026-12-01' },
      ],
      paging: { next: 'https://graph.facebook.com/v27.0/act_123/insights?after=abc&access_token=SHOULD-BE-REMOVED' },
    });
    if (u.searchParams.get('after') === 'abc') return json({
      data: [{ campaign_id: '111', campaign_name: 'Linen Shirt | Prospecting', spend: '7.66', date_start: '2026-12-02' }],
      paging: {},
    });
    throw new Error('unexpected ' + url);
  };
  fn.calls = calls;
  return fn;
}

function store() {
  const db = openDatabase();
  db.prepare(`INSERT INTO products (id, title, group_id, group_title, unit_cost_cents) VALUES
    (1, 'Linen Shirt – S', 'gid://shopify/Product/1', 'Linen Shirt', 1000),
    (2, 'Linen Shirt – M', 'gid://shopify/Product/1', 'Linen Shirt', 1000),
    (3, 'Mug', NULL, NULL, 200)`).run();
  return db;
}

test('sync stores spend per campaign per day, following pages', async () => {
  const db = store();
  const fetchFn = fakeMeta();
  const r = await syncMeta(db, new MetaClient(config, fetchFn), { now: new Date('2026-12-08T12:00:00Z'), shopCurrency: 'EUR' });
  assert.deepEqual(r, { account: 'My ads', currency: 'EUR', rows: 3, campaigns: 2, since: '2026-09-10', warning: null });
  const rows = db.prepare('SELECT date, campaign, amount_cents, external_campaign_id FROM ad_spend ORDER BY date, external_campaign_id').all().map((x) => ({ ...x }));
  assert.deepEqual(rows, [
    { date: '2026-12-01', campaign: 'Linen Shirt | Prospecting', amount_cents: 1234, external_campaign_id: '111' },
    { date: '2026-12-01', campaign: 'Brand | Retargeting', amount_cents: 500, external_campaign_id: '222' },
    { date: '2026-12-02', campaign: 'Linen Shirt | Prospecting', amount_cents: 766, external_campaign_id: '111' },
  ]);
  // The token is sent in a header and never appears in a URL
  for (const c of fetchFn.calls) {
    assert.ok(!c.url.includes('SECRET-TOKEN') && !c.url.includes('access_token'));
    assert.equal(c.init.headers.Authorization, 'Bearer SECRET-TOKEN');
  }
});

test('running the sync twice does not double the spend', async () => {
  const db = store();
  const client = new MetaClient(config, fakeMeta());
  await syncMeta(db, client, { now: new Date('2026-12-08T12:00:00Z') });
  await syncMeta(db, client, { now: new Date('2026-12-08T12:00:00Z') });
  assert.equal(db.prepare('SELECT SUM(amount_cents) AS t FROM ad_spend').get().t, 1234 + 500 + 766);
});

test('currency mismatch gives a warning; invalid token a clear error', async () => {
  const r = await syncMeta(store(), new MetaClient(config, fakeMeta()), { now: new Date('2026-12-08T12:00:00Z'), shopCurrency: 'PLN' });
  assert.match(r.warning, /EUR.*PLN/);
  await assert.rejects(syncMeta(store(), new MetaClient(config, fakeMeta({ error: { code: 190, message: 'bad' } }))), /token is invalid/);
});

test('campaigns: suggestion, linking and profit per product group', async () => {
  const db = store();
  await syncMeta(db, new MetaClient(config, fakeMeta()), { now: new Date('2026-12-08T12:00:00Z') });
  let list = listCampaigns(db, '2026-12-01', '2026-12-08');
  assert.equal(list[0].name, 'Linen Shirt | Prospecting');
  assert.equal(list[0].spend_cents, 2000);
  assert.equal(list[0].suggestion.title, 'Linen Shirt');
  assert.equal(list[1].suggestion, null);

  linkCampaign(db, 'meta', '111', list[0].suggestion.key);
  list = listCampaigns(db, '2026-12-01', '2026-12-08');
  assert.equal(list[0].product_title, 'Linen Shirt');
  assert.equal(list[0].suggestion, null);

  // Sales of two sizes are grouped into one product, with the linked ad spend
  db.prepare("INSERT INTO orders (id, date, tax_region, prices_include_tax) VALUES (1, '2026-12-01', 'NL', 1)").run();
  db.prepare('INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents) VALUES (1, 1, 1, 6050), (1, 2, 1, 6050)').run();
  const r = profitByProduct(db, '2026-12-01', '2026-12-08');
  const shirt = r.products.find((p) => p.product === 'Linen Shirt');
  assert.equal(shirt.units, 2);
  assert.equal(shirt.adSpend, 2000);
  assert.equal(r.unassignedAdSpend, 500);

  linkCampaign(db, 'meta', '111', null);
  assert.equal(profitByProduct(db, '2026-12-01', '2026-12-08').unassignedAdSpend, 2500);
  assert.throws(() => linkCampaign(db, 'meta', '111', 'nope'));
});

test('helpers', () => {
  assert.equal(normalize('Linen Shirt – Blue!'), 'linen shirt blue');
  assert.equal(suggestProduct('TOF | Jurk Ánna | broad', [{ key: 'a', title: 'Jurk Anna' }, { key: 'b', title: 'Jurk' }]).key, 'a');
  assert.equal(suggestProduct('Brand awareness', [{ key: 'a', title: 'Mug' }]), null);
  assert.equal(metaConfigFromEnv({}), null);
  assert.equal(metaConfigFromEnv({ META_ACCESS_TOKEN: 't', META_AD_ACCOUNT_ID: 'act_42' }).accountId, '42');
});
