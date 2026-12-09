// Pulls the latest Shopify and Meta data without opening the app:  npm run sync
import { openDatabase } from './database.js';
import { makeSync } from './sync-all.js';

const db = openDatabase(process.env.DB_FILE || new URL('../data/profit.db', import.meta.url).pathname);
const sync = makeSync(db);
if (!sync) {
  console.error('Nothing is configured. Copy .env.example to .env and fill in your Shopify and/or Meta keys.');
  process.exit(1);
}
const r = await sync();
for (const m of r.messages) console.log(m);
for (const w of r.warnings) console.log('Note: ' + w);
