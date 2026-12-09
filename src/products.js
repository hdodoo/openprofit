// Product costs: list products, set a cost by hand, and import/export costs as CSV.
// A cost entered in OpenProfit (manual_cost_cents) always wins over the Shopify "Cost per item",
// and a Shopify sync never overwrites it.

const EFFECTIVE = 'COALESCE(p.manual_cost_cents, p.unit_cost_cents)';

// filter: 'missing' = sold but no cost, 'sold' = sold at least once, 'all' = everything
export function listProducts(db, { q = '', filter = 'missing', limit = 200 } = {}) {
  const where = [];
  const params = [];
  if (q) {
    where.push('(p.title LIKE ? OR p.sku LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }
  if (filter === 'sold' || filter === 'missing') where.push('COALESCE(s.units, 0) > 0');
  if (filter === 'missing') where.push(`${EFFECTIVE} = 0`);

  const sql = `
    SELECT p.id, p.title, p.sku, p.unit_cost_cents AS shopify_cost_cents, p.manual_cost_cents,
           ${EFFECTIVE} AS cost_cents, COALESCE(s.units, 0) AS units_sold
    FROM products p
    LEFT JOIN (SELECT product_id, SUM(quantity) AS units FROM order_items GROUP BY product_id) s ON s.product_id = p.id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY units_sold DESC, p.title
    LIMIT ?`;
  const rows = db.prepare(sql).all(...params, limit);

  const counts = db.prepare(`
    SELECT COUNT(*) AS products,
           SUM(COALESCE(s.units, 0) > 0) AS sold,
           SUM(COALESCE(s.units, 0) > 0 AND ${EFFECTIVE} = 0) AS sold_without_cost
    FROM products p
    LEFT JOIN (SELECT product_id, SUM(quantity) AS units FROM order_items GROUP BY product_id) s ON s.product_id = p.id
  `).get();
  return { products: rows, counts: { products: counts.products, sold: counts.sold ?? 0, soldWithoutCost: counts.sold_without_cost ?? 0 } };
}

// cents = null removes the manual cost (the Shopify cost is used again).
export function setProductCost(db, id, cents) {
  if (cents !== null && (!Number.isInteger(cents) || cents < 0)) throw new Error('Cost must be 0 or more');
  const r = db.prepare('UPDATE products SET manual_cost_cents = ? WHERE id = ?').run(cents, id);
  if (!r.changes) throw new Error('Product not found');
  return db.prepare(`SELECT p.id, p.manual_cost_cents, ${EFFECTIVE} AS cost_cents FROM products p WHERE p.id = ?`).get(id);
}

// ---------- CSV ----------

// Reads a CSV made by Excel, Numbers or Google Sheets. Works with ',' or ';' as separator.
export function parseCsv(text) {
  const firstLine = text.replace(/^﻿/, '').split(/\r?\n/)[0] ?? '';
  const sep = (firstLine.match(/;/g) ?? []).length > (firstLine.match(/,/g) ?? []).length ? ';' : ',';
  const rows = [];
  let row = [], cell = '', quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

// "12,50" / "12.50" / "€ 1.234,50" / "1,234.50" -> cents
export function parseMoney(value) {
  let s = String(value ?? '').replace(/[^\d.,-]/g, '');
  if (!s) return null;
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
  if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');   // 1.234,50
  else s = s.replace(/,/g, '');                                           // 1,234.50
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

// Columns (any order, case-insensitive): sku, title, cost. Matches on SKU first, then on exact title.
export function importCosts(db, csvText) {
  const rows = parseCsv(csvText);
  if (!rows.length) throw new Error('The file is empty');
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (names) => header.findIndex((h) => names.includes(h));
  const iSku = col(['sku']);
  const iTitle = col(['title', 'product', 'name']);
  const iCost = col(['cost', 'cost per item', 'unit cost', 'cost_price']);
  if (iCost < 0 || (iSku < 0 && iTitle < 0)) throw new Error('The first row needs the columns "sku" and/or "title", and "cost"');

  const bySku = db.prepare('SELECT id FROM products WHERE sku = ?');
  const byTitle = db.prepare('SELECT id FROM products WHERE title = ?');
  const update = db.prepare('UPDATE products SET manual_cost_cents = ? WHERE id = ?');
  const result = { updated: 0, skipped: 0, notFound: [] };

  db.exec('BEGIN');
  try {
    for (const r of rows.slice(1)) {
      const cost = parseMoney(r[iCost]);
      const sku = iSku >= 0 ? r[iSku]?.trim() : '';
      const title = iTitle >= 0 ? r[iTitle]?.trim() : '';
      if (cost === null) { result.skipped++; continue; }
      let matches = sku ? bySku.all(sku) : [];
      if (!matches.length && title) matches = byTitle.all(title);
      if (!matches.length) { result.notFound.push(sku || title); continue; }
      for (const m of matches) update.run(cost, m.id);
      result.updated += matches.length;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  result.notFound = result.notFound.slice(0, 20);
  return result;
}

const csvCell = (v) => (/[",;\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

// A ready-to-fill list: all products, best sellers first.
export function exportCosts(db) {
  const rows = db.prepare(`
    SELECT p.sku, p.title, ${EFFECTIVE} AS cost, COALESCE(s.units, 0) AS units_sold
    FROM products p
    LEFT JOIN (SELECT product_id, SUM(quantity) AS units FROM order_items GROUP BY product_id) s ON s.product_id = p.id
    ORDER BY units_sold DESC, p.title
  `).all();
  const lines = ['sku,title,cost,units_sold', ...rows.map((r) =>
    [r.sku ?? '', r.title, r.cost ? (r.cost / 100).toFixed(2) : '', r.units_sold].map(csvCell).join(','))];
  return lines.join('\n') + '\n';
}
