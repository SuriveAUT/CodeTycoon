// stocks.js – Aktien der Ressourcen-Börse. Kurse kommen vom Server, Boni werden lokal berechnet.
// Dividende: jede Aktie erhöht die Produktion ihrer Ressource um DIVIDEND_PER_SHARE (Anteil), gedeckelt.
export const DIVIDEND_PER_SHARE = 0.0001; // +0,01% je Aktie
export const MAX_DIVIDEND_BONUS = 0.5;    // max. +50% je Ressource
// Höchstens so viele Aktien je Trade (Max/Alle) – gleich dem Server-Limit je Nutzer und Tick
// (backend/lib/stockMarket.js MAX_SHARES_PER_TRADE / MAX_USER_SHARES_PER_TICK, Fix-Welle 2 Fund 9)
export const MAX_SHARES_PER_TRADE = 100_000;

export function dividendBonusForShares(shares) {
  return Math.min(MAX_DIVIDEND_BONUS, (shares || 0) * DIVIDEND_PER_SHARE);
}

export const STOCKS = [
  {
    id: 'stk_scrap',
    name: 'StackOverflow GmbH',
    ticker: 'SOF',
    resource: 'scrap',
    basePrice: 50,
    volatility: 0.20,
  },
  {
    id: 'stk_energy',
    name: 'Venture Capital AG',
    ticker: 'VCA',
    resource: 'energy',
    basePrice: 100,
    volatility: 0.15,
  },
  {
    id: 'stk_alloy',
    name: 'Bug Tracker Corp.',
    ticker: 'BTC',
    resource: 'alloy',
    basePrice: 80,
    volatility: 0.26,
  },
  {
    id: 'stk_components',
    name: 'npm Registry ETF',
    ticker: 'NPM',
    resource: 'components',
    basePrice: 160,
    volatility: 0.22,
  },
  {
    id: 'stk_data',
    name: 'DAU Analytics GmbH',
    ticker: 'DAU',
    resource: 'data',
    basePrice: 220,
    volatility: 0.28,
  },
  {
    id: 'stk_research',
    name: 'Innovation Labs SE',
    ticker: 'INN',
    resource: 'research',
    basePrice: 380,
    volatility: 0.32,
  },
  {
    id: 'stk_influence',
    name: 'Social Media Fonds',
    ticker: 'SMF',
    resource: 'influence',
    basePrice: 200,
    volatility: 0.38,
  },
  {
    id: 'stk_relics',
    name: 'COBOL Heritage AG',
    ticker: 'COB',
    resource: 'relics',
    basePrice: 900,
    volatility: 0.45,
  },
];
