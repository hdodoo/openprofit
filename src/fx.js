// Exchange rate between the store currency and the currency you want to see.
// Rates come from the European Central Bank via frankfurter.dev (free, no account).
// Only the two currency codes are sent: never amounts or store data.
// The rate is fetched at most once per day and kept in the database, so the app
// keeps working offline with the last known rate.
import { getSettings, setSetting } from './database.js';

const API = 'https://api.frankfurter.dev/v1/latest';

export async function exchangeRate(db, { fetchFn = fetch, today = new Date().toISOString().slice(0, 10) } = {}) {
  const s = getSettings(db);
  const store = s.currency;
  const display = s.display_currency === 'store' ? store : s.display_currency;
  if (display === store) return { store, display, rate: 1, date: null };

  const cache = s.fx_cache ? JSON.parse(s.fx_cache) : null;
  const sameCache = cache && cache.store === store && cache.display === display;
  if (sameCache && cache.fetched === today) return { store, display, rate: cache.rate, date: cache.date };

  try {
    const url = `${API}?base=${encodeURIComponent(store)}&symbols=${encodeURIComponent(display)}`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`exchange rate service answered ${res.status}`);
    const body = await res.json();
    const rate = body.rates?.[display];
    if (!(rate > 0)) throw new Error(`no rate for ${store} → ${display}`);
    setSetting(db, 'fx_cache', JSON.stringify({ store, display, rate, date: body.date, fetched: today }));
    return { store, display, rate, date: body.date };
  } catch (err) {
    // offline or unknown currency: use the last known rate, otherwise show the store currency
    if (sameCache) return { store, display, rate: cache.rate, date: cache.date, stale: true };
    return { store, display: store, rate: 1, date: null, error: `Could not get an exchange rate (${err.message}). Showing ${store}.` };
  }
}
