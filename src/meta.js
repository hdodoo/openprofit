// Pulls ad spend per campaign per day from Meta (Facebook & Instagram ads).
//
// Authentication: a System User access token from Meta Business Manager with the
// `ads_read` permission (it does not expire). See the README for the steps.
// Docs: https://developers.facebook.com/docs/marketing-api/insights

export function metaConfigFromEnv(env = process.env) {
  const { META_ACCESS_TOKEN, META_AD_ACCOUNT_ID } = env;
  if (!META_ACCESS_TOKEN || !META_AD_ACCOUNT_ID) return null;
  return {
    token: META_ACCESS_TOKEN.trim(),
    accountId: META_AD_ACCOUNT_ID.trim().replace(/^act_/, ''),
    apiVersion: env.META_API_VERSION || 'v27.0',
  };
}

export class MetaClient {
  constructor(config, fetchFn = fetch) {
    this.config = config;
    this.fetch = fetchFn;
    this.base = `https://graph.facebook.com/${config.apiVersion}`;
  }

  // The token goes in a header, never in the URL.
  async get(urlOrPath, params = {}, attempt = 1) {
    const url = new URL(urlOrPath.startsWith('http') ? urlOrPath : this.base + urlOrPath);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.delete('access_token');
    const res = await this.fetch(url.toString(), { headers: { Authorization: `Bearer ${this.config.token}` } });
    const body = await res.json();
    if (body.error) {
      const { code, message } = body.error;
      if ([4, 17, 32, 613, 80004].includes(code) && attempt <= 4) { // rate limits: wait and retry
        await new Promise((r) => setTimeout(r, 5000 * attempt));
        return this.get(urlOrPath, params, attempt + 1);
      }
      if (code === 190) throw new Error('Meta login failed: the access token is invalid or expired. Create a new token (see README).');
      if (code === 100 || code === 200) throw new Error(`Meta: no access to ad account act_${this.config.accountId}. Check META_AD_ACCOUNT_ID and the token's ads_read permission. (${message})`);
      throw new Error(`Meta API error: ${message}`);
    }
    return body;
  }
}

const cents = (amount) => Math.round(Number(amount ?? 0) * 100);

export async function syncMeta(db, client, { days = 90, now = new Date(), shopCurrency } = {}) {
  const account = await client.get(`/act_${client.config.accountId}`, { fields: 'name,currency' });

  const until = now.toISOString().slice(0, 10);
  const since = new Date(now.getTime() - (days - 1) * 86400000).toISOString().slice(0, 10);
  const rows = [];
  let page = await client.get(`/act_${client.config.accountId}/insights`, {
    level: 'campaign',
    fields: 'campaign_id,campaign_name,spend',
    time_increment: '1',
    time_range: JSON.stringify({ since, until }),
    limit: '500',
  });
  rows.push(...(page.data ?? []));
  while (page.paging?.next) {
    page = await client.get(page.paging.next);
    rows.push(...(page.data ?? []));
  }

  const upsert = db.prepare(`
    INSERT INTO ad_spend (date, platform, campaign, amount_cents, external_campaign_id)
    VALUES (?, 'meta', ?, ?, ?)
    ON CONFLICT (platform, external_campaign_id, date) WHERE external_campaign_id IS NOT NULL
    DO UPDATE SET campaign = excluded.campaign, amount_cents = excluded.amount_cents
  `);
  db.exec('BEGIN');
  try {
    for (const r of rows) upsert.run(r.date_start, r.campaign_name, cents(r.spend), r.campaign_id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const campaigns = new Set(rows.map((r) => r.campaign_id)).size;
  const warning = shopCurrency && account.currency !== shopCurrency
    ? `Your Meta ad account uses ${account.currency} but your store uses ${shopCurrency}. Amounts are not converted.`
    : null;
  return { account: account.name, currency: account.currency, rows: rows.length, campaigns, since, warning };
}
