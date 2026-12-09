# OpenProfit

**See your real profit, not just your ROAS.**

OpenProfit is a free, open-source profit tracker for Shopify stores. It runs on your own computer, and your store data never leaves it.

A product can show a 3x ROAS and still lose money once you subtract tax, product costs, shipping, payment fees and fixed costs. OpenProfit does that math for every day and every product.

## What it does

- **Profit per day**: revenue (without tax, after refunds), cost of goods, shipping, payment fees, ad spend, fixed costs, profit, margin and ROAS, with a **TOTAL** row.
- **Profit per product**: which products make money and which ones lose it (all sizes and colours of a product together).
- **Product costs**: enter the cost per unit in the app, or import a CSV list from Excel. Your costs win over the Shopify "Cost per item".
- **Meta ads**: ad spend per campaign per day from Facebook & Instagram, and a **Campaigns** tab to link each campaign to the product it promotes (with automatic suggestions).
- **Show amounts in your own currency**: by default everything is shown in euro. Choose another currency, or your store currency, under Settings. Other currencies are converted with the daily European Central Bank rate (via frankfurter.dev; only the two currency codes are sent).
- **Tax rates per country**: tick the countries you sell to and set the rate for each. Defaults are included for all 27 EU countries, the UK, Norway, Switzerland and the United States.
- **Settings**: payment fees, your shipping cost per order, and monthly fixed costs (Shopify plan, apps, team).
- **Shopify sync**: pulls products (with cost per item) and orders from your own store.

Coming next: Google and TikTok ads.

## Try the demo (fake data)

You need [Node.js](https://nodejs.org) 24 or newer.

```bash
git clone https://github.com/hdodoo/openprofit.git
cd openprofit
npm run demo
```

Open http://localhost:3220. There are no dependencies to install.

## Connect your own Shopify store

1. Go to the [Shopify Dev Dashboard](https://dev.shopify.com/dashboard) and create an app ("Start from Dev Dashboard").
2. Create a version with these access scopes: `read_orders`, `read_products`, `read_inventory`.
3. Install the app on your store.
4. Copy the **Client ID** and **Client secret** from the app's settings.
5. In the project folder, copy `.env.example` to `.env` and fill it in.
6. Run `npm start`, open http://localhost:3220 and click **Sync Shopify** (or run `npm run sync`).

OpenProfit uses Shopify's [client credentials grant](https://shopify.dev/docs/apps/build/authentication-authorization/client-credentials-grant): the app swaps its ID and secret for a token that lasts 24 hours.

**Good to know**

- Shopify only gives the **last 60 days** of orders with `read_orders`. After the first sync OpenProfit keeps everything in its own database, so your history keeps growing. Older orders need the `read_all_orders` scope.
- OpenProfit reads only amounts, products and the shipping **country** (for the tax rate). It never reads names, emails or street addresses. If your app has no access to the shipping address, every order uses your home country's tax rate.
- Set the **cost per item** for your products in Shopify (Products → variant → Cost per item).

## Connect Meta ads (Facebook & Instagram)

> **Status: not yet tested with a real ad account.** The Meta sync is covered by automated tests against a simulated Meta API, but has not been run against a live account. If you try it, please open an issue to say whether it worked.

You need a **System User token** with read-only access to your ad account. It does not expire.

1. In [Meta for Developers](https://developers.facebook.com/apps), create an app of type **Business** and connect it to your business portfolio.
2. In [Business settings](https://business.facebook.com/settings) → **Users → System users**, add a system user (role: Employee).
3. Click **Assign assets** → **Ad accounts** → pick your ad account → turn on **View performance** only.
4. Click **Generate new token** → choose your app → expiry **Never** → permission **`ads_read`** → generate and copy the token.
5. Find your ad account ID in Ads Manager (the number after `act=` in the address bar).
6. Add both to `.env`:
   ```
   META_AD_ACCOUNT_ID=1234567890
   META_ACCESS_TOKEN=your-token
   ```
7. Restart OpenProfit and click **Sync**. Then open the **Campaigns** tab and link campaigns to products.

OpenProfit only reads spend per campaign per day (last 90 days on each sync). The token is sent in a request header and stays on your computer. If your ad account and your store use different currencies, OpenProfit warns you: amounts are not converted.

## How profit is calculated

```
Revenue        = what the customer paid, minus tax, minus refunds
Profit         = Revenue
               − cost of goods (cost per item × units)
               − shipping cost per order
               − payment fees (percent + fixed per order)
               − ad spend
               − fixed costs (monthly amount spread over the days of the month)
```

Tax: in the EU, prices include VAT, so VAT is taken *out* of the price. In the US, sales tax is added *on top* and is not your revenue. OpenProfit reads this from each Shopify order.

Orders from a country you did not tick in **Tax rates** use your **home country** rate. This matches how small EU sellers below the €10,000 OSS threshold charge their own country's VAT.

> The included tax rates are standard rates, checked on 8 December 2026 (EU: European Commission TEDB; United States: 0% by default, as there is no national sales tax; enter your own rate if you collect it). Reduced rates (food, books, children's clothes) are not applied automatically. This is not tax advice.

## Development

```bash
npm test
```

- `src/profit.js`: the profit calculation
- `src/tax-rates.js`: default tax rates and sources
- `src/shopify.js`: Shopify sync
- `src/meta.js`, `src/campaigns.js`: Meta ad spend and campaign-to-product links
- `src/products.js`: product costs and CSV import/export
- `src/server.js` + `public/index.html`: the web app
- Data lives in `data/profit.db` (SQLite, built into Node.js)

## Contributing

Ideas, bug reports and improvements are welcome:

- Found a bug or have an idea? Open an [issue](https://github.com/hdodoo/openprofit/issues).
- Want to change something? Fork the repository, make your change, run `npm test`, and open a pull request.
- Never put real store data, tokens or secrets in issues, tests or commits.

## License

[AGPL-3.0-or-later](LICENSE). You may use, change and share OpenProfit for free. If you offer a changed version as an online service, you must share your changes too.
