// Exchange rate: fetched once per day, kept for offline use, never sends amounts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, setSetting } from '../src/database.js';
import { exchangeRate } from '../src/fx.js';

const fakeFetch = (rate, calls = []) => async (url) => {
  calls.push(url);
  return { ok: true, json: async () => ({ base: 'PLN', date: '2026-12-08', rates: { EUR: rate } }) };
};

test('same currency: no conversion and no request', async () => {
  const db = openDatabase();
  setSetting(db, 'currency', 'EUR');
  const calls = [];
  assert.deepEqual(await exchangeRate(db, { fetchFn: fakeFetch(1, calls) }), { store: 'EUR', display: 'EUR', rate: 1, date: null });
  assert.equal(calls.length, 0);
});

test('store in PLN, shown in EUR: fetched once per day', async () => {
  const db = openDatabase();
  setSetting(db, 'currency', 'PLN');
  const calls = [];
  const r = await exchangeRate(db, { fetchFn: fakeFetch(0.2248, calls), today: '2026-12-09' });
  assert.equal(r.rate, 0.2248);
  assert.equal(r.display, 'EUR');
  assert.equal(calls[0], 'https://api.frankfurter.dev/v1/latest?base=PLN&symbols=EUR');
  await exchangeRate(db, { fetchFn: fakeFetch(0.3, calls), today: '2026-12-09' });
  assert.equal(calls.length, 1); // second call the same day uses the saved rate
});

test('offline: last known rate, or the store currency if there is none', async () => {
  const db = openDatabase();
  setSetting(db, 'currency', 'PLN');
  const down = async () => { throw new Error('offline'); };
  const first = await exchangeRate(db, { fetchFn: down, today: '2026-12-09' });
  assert.equal(first.display, 'PLN');
  assert.equal(first.rate, 1);
  assert.match(first.error, /offline/);
  await exchangeRate(db, { fetchFn: fakeFetch(0.2248), today: '2026-12-09' });
  const later = await exchangeRate(db, { fetchFn: down, today: '2026-12-10' });
  assert.equal(later.rate, 0.2248);
  assert.equal(later.stale, true);
});

test('display currency must be a currency code or "store"', () => {
  const db = openDatabase();
  setSetting(db, 'display_currency', 'store');
  setSetting(db, 'display_currency', 'GBP');
  assert.throws(() => setSetting(db, 'display_currency', 'euro'));
});
