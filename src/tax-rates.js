// Standard sales tax / VAT rates, used as defaults in the "Tax rates" tab.
// Users can change every rate in the app. Always check with your accountant.
//
// Sources (checked 8 December 2026):
// - EU + UK: European Commission TEDB (via vatratefinder.com, verified 2026-08-23),
//   cross-checked with Tax Foundation "VAT Rates in Europe 2026".
// - Norway, Switzerland: national standard rates.
// - United States: one row for the whole country. The US has no national VAT or sales
//   tax, so the default is 0%. If you collect sales tax, enter your own average rate.

export const TAX_RATES_AS_OF = '2026-12-08';

const EU = [
  ['AT', 'Austria', 20], ['BE', 'Belgium', 21], ['BG', 'Bulgaria', 20], ['HR', 'Croatia', 25],
  ['CY', 'Cyprus', 19], ['CZ', 'Czech Republic', 21], ['DK', 'Denmark', 25], ['EE', 'Estonia', 24],
  ['FI', 'Finland', 25.5], ['FR', 'France', 20], ['DE', 'Germany', 19], ['GR', 'Greece', 24],
  ['HU', 'Hungary', 27], ['IE', 'Ireland', 23], ['IT', 'Italy', 22], ['LV', 'Latvia', 21],
  ['LT', 'Lithuania', 21], ['LU', 'Luxembourg', 17], ['MT', 'Malta', 18], ['NL', 'Netherlands', 21],
  ['PL', 'Poland', 23], ['PT', 'Portugal', 23], ['RO', 'Romania', 21], ['SK', 'Slovakia', 23],
  ['SI', 'Slovenia', 22], ['ES', 'Spain', 21], ['SE', 'Sweden', 25],
];

const EUROPE_OTHER = [
  ['GB', 'United Kingdom', 20], ['NO', 'Norway', 25], ['CH', 'Switzerland', 8.1],
];


export const DEFAULT_TAX_RATES = [
  ...EU.map(([code, name, rate]) => ({ region: code, name, area: 'EU', rate })),
  ...EUROPE_OTHER.map(([code, name, rate]) => ({ region: code, name, area: 'Europe (non-EU)', rate })),
  { region: 'US', name: 'United States', area: 'North America', rate: 0 },
];
