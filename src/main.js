// Starts the app:  npm start   (then open http://localhost:3220)
import { openDatabase } from './database.js';
import { createApp } from './server.js';
import { makeSync, configuredSources } from './sync-all.js';
import { shopifyConfigFromEnv } from './shopify.js';
import { metaConfigFromEnv } from './meta.js';

const dbFile = process.env.DB_FILE || new URL('../data/profit.db', import.meta.url).pathname;
const port = Number(process.env.PORT) || 3220;
const db = openDatabase(dbFile);
const sources = configuredSources();

const connections = { shopify: shopifyConfigFromEnv()?.shop ?? null, meta: !!metaConfigFromEnv() };

createApp(db, { sync: makeSync(db), connections }).listen(port, '127.0.0.1', () => {
  console.log(`OpenProfit running on http://localhost:${port}  (database: ${dbFile})`);
  console.log(sources.length ? `Connected: ${sources.join(', ')}` : 'Nothing connected yet: copy .env.example to .env and fill it in.');
});
