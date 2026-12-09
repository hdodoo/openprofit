// Runs every configured sync (Shopify, Meta) and returns one summary.
import { getSettings } from './database.js';
import { ShopifyClient, shopifyConfigFromEnv, syncShopify } from './shopify.js';
import { MetaClient, metaConfigFromEnv, syncMeta } from './meta.js';

export function makeSync(db, env = process.env) {
  const shopifyConfig = shopifyConfigFromEnv(env);
  const metaConfig = metaConfigFromEnv(env);
  if (!shopifyConfig && !metaConfig) return undefined;
  const shopify = shopifyConfig ? new ShopifyClient(shopifyConfig) : null;
  const meta = metaConfig ? new MetaClient(metaConfig) : null;

  return async () => {
    const result = { messages: [], warnings: [] };
    if (shopify) {
      const r = await syncShopify(db, shopify);
      result.messages.push(`Shopify: ${r.products} products, ${r.orders} orders since ${r.since}.`);
      if (!r.addressAccess) result.warnings.push('No access to the shipping country: all orders use your home country tax rate.');
    }
    if (meta) {
      const r = await syncMeta(db, meta, { shopCurrency: getSettings(db).currency });
      result.messages.push(`Meta: ${r.campaigns} campaigns (${r.rows} campaign-days) since ${r.since}.`);
      if (r.warning) result.warnings.push(r.warning);
    }
    return result;
  };
}

export const configuredSources = (env = process.env) =>
  [shopifyConfigFromEnv(env) && 'Shopify', metaConfigFromEnv(env) && 'Meta'].filter(Boolean);
