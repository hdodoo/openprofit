// Link ad campaigns to products, so ad spend counts toward the right product's profit.

import { groupKey } from './profit.js';

// Lowercase, no accents, only letters/digits: "Linen Shirt – Blue" -> "linen shirt blue"
export function normalize(text) {
  return String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

export function productGroups(db) {
  const seen = new Map();
  for (const p of db.prepare('SELECT id, title, group_id, group_title FROM products ORDER BY group_title, title').all()) {
    const key = groupKey(p);
    if (!seen.has(key)) seen.set(key, { key, title: p.group_title ?? p.title });
  }
  return [...seen.values()];
}

// Suggest the product whose name appears in the campaign name (the longest match wins).
export function suggestProduct(campaignName, groups) {
  const name = ` ${normalize(campaignName)} `;
  let best = null;
  for (const g of groups) {
    const t = normalize(g.title);
    if (t.length >= 3 && name.includes(` ${t} `) && (!best || t.length > normalize(best.title).length)) best = g;
  }
  return best;
}

export function listCampaigns(db, from, to) {
  const groups = productGroups(db);
  const titles = new Map(groups.map((g) => [g.key, g.title]));
  const rows = db.prepare(`
    SELECT a.platform, a.external_campaign_id AS campaign_id,
           (SELECT campaign FROM ad_spend x WHERE x.platform = a.platform AND x.external_campaign_id = a.external_campaign_id
            ORDER BY date DESC LIMIT 1) AS name,
           SUM(a.amount_cents) AS spend_cents, MAX(a.date) AS last_date, l.product_group
    FROM ad_spend a
    LEFT JOIN campaign_links l ON l.platform = a.platform AND l.campaign_id = a.external_campaign_id
    WHERE a.external_campaign_id IS NOT NULL AND a.date BETWEEN ? AND ?
    GROUP BY a.platform, a.external_campaign_id
    ORDER BY spend_cents DESC
  `).all(from, to);
  return rows.map((r) => {
    const suggestion = r.product_group ? null : suggestProduct(r.name, groups);
    return {
      ...r,
      product_title: r.product_group ? titles.get(r.product_group) ?? '(product removed)' : null,
      suggestion: suggestion ? { key: suggestion.key, title: suggestion.title } : null,
    };
  });
}

// productGroup = null removes the link.
export function linkCampaign(db, platform, campaignId, productGroup) {
  if (productGroup === null) {
    db.prepare('DELETE FROM campaign_links WHERE platform = ? AND campaign_id = ?').run(platform, campaignId);
    return { ok: true };
  }
  if (!productGroups(db).some((g) => g.key === productGroup)) throw new Error('Unknown product');
  db.prepare(`INSERT INTO campaign_links (platform, campaign_id, product_group) VALUES (?, ?, ?)
              ON CONFLICT (platform, campaign_id) DO UPDATE SET product_group = excluded.product_group`)
    .run(platform, campaignId, productGroup);
  return { ok: true };
}
