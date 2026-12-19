// Shared stock market engine — single source of truth for all players
const db = require('../db');

const STOCKS = [
  { id: 'stk_scrap',      basePrice: 50,  volatility: 0.20 },
  { id: 'stk_energy',     basePrice: 100, volatility: 0.15 },
  { id: 'stk_alloy',      basePrice: 80,  volatility: 0.26 },
  { id: 'stk_components', basePrice: 160, volatility: 0.22 },
  { id: 'stk_data',       basePrice: 220, volatility: 0.28 },
  { id: 'stk_research',   basePrice: 380, volatility: 0.32 },
  { id: 'stk_influence',  basePrice: 200, volatility: 0.38 },
  { id: 'stk_relics',     basePrice: 900, volatility: 0.45 },
];

const STOCK_BY_ID = new Map(STOCKS.map(s => [s.id, s]));

// Handelsgrenzen (CT-N3): positive ganze Zahl je Trade, gedeckeltes Volumen je Aktie und Tick, damit buyVol/sellVol
// endlich bleiben (Infinity → pressure = NaN → Kurs dauerhaft NaN).
// Fix-Welle 2, Fund 9: Je Nutzer, Aktie und Tick zählen höchstens MAX_USER_SHARES_PER_TICK Stück (Kauf + Verkauf),
// damit ein Account mit 120 Trades/min den gemeinsamen Kurs nicht allein treibt. Der Dividenden-Cap liegt bei
// 5.000 Aktien – normales Spiel erreicht die Grenze nie. Client-Max/Alle (src/data/stocks.js) nutzt dieselbe Zahl.
const MAX_SHARES_PER_TRADE = 100_000;
const MAX_USER_SHARES_PER_TICK = 100_000;
const MAX_VOLUME_PER_TICK = 1e12;
const USER_BOOK_IDLE_MS = 60 * 60 * 1000;

const UPDATE_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const HISTORY_EVERY_TICKS = 6;             // one history point per 30 minutes …
const MAX_HISTORY = 48;                    // … for a 24 h chart; the last point is always the live price
const SIGMA_PER_TICK = 0.06;               // log-price noise per tick = volatility × 0.06 (roughly ±10–25 % per day)
const MEAN_REVERSION = 0.005;              // pull toward base price per tick (half-life ~11 h)

let ticksSinceHistory = 0;

// In-memory cache — populated from DB on startup. Ohne Prototyp: stockId "__proto__" trifft nichts.
const cache = Object.create(null);

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const cleanVolume = (v) => (isFiniteNumber(v) && v > 0 ? Math.min(v, MAX_VOLUME_PER_TICK) : 0);
const clampPrice = (stock, p) => Math.max(stock.basePrice * 0.08, Math.min(stock.basePrice * 10, p));
const cleanPrice = (stock, p) => (isFiniteNumber(p) && p > 0 ? clampPrice(stock, p) : stock.basePrice);

function isValidStockId(stockId) {
  return typeof stockId === 'string' && STOCK_BY_ID.has(stockId);
}

function isValidShares(shares) {
  return Number.isSafeInteger(shares) && shares >= 1 && shares <= MAX_SHARES_PER_TRADE;
}

// Zeile aus der DB in einen sauberen Cache-Eintrag (repariert NaN/Infinity/NULL aus früheren Angriffen)
function repairEntry(stock, row) {
  let history = [];
  try { history = JSON.parse(row.history); } catch (_) { /* leer */ }
  if (!Array.isArray(history)) history = [];
  history = history.filter(p => isFiniteNumber(p) && p > 0).map(p => clampPrice(stock, p)).slice(-MAX_HISTORY);
  const price = cleanPrice(stock, row.price);
  if (!history.length) history = [price];
  const entry = {
    price,
    history,
    buyVol: cleanVolume(row.buy_volume),
    sellVol: cleanVolume(row.sell_volume),
    lastUpdated: isFiniteNumber(row.last_updated) ? row.last_updated : 0,
  };
  const repaired = entry.price !== row.price || entry.buyVol !== (row.buy_volume || 0) || entry.sellVol !== (row.sell_volume || 0)
    || JSON.stringify(history) !== row.history;
  return { entry, repaired };
}

function normalRandom() {
  // Box-Muller transform for normally distributed random variable
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Mean-reverting random walk in log space (Ornstein-Uhlenbeck), so prices swing noticeably from day to day
// but keep returning to their base price.
function nextPrice(stock, currentPrice, buyVol, sellVol) {
  const sigma = stock.volatility * SIGMA_PER_TICK;
  const logRatio = Math.log(cleanPrice(stock, currentPrice) / stock.basePrice);

  // Supply/demand: net buy pressure moves price up, net sell pressure moves it down (max ±4%)
  const buy = cleanVolume(buyVol), sell = cleanVolume(sellVol);
  const totalVol = buy + sell;
  const pressure = totalVol > 0 ? ((buy - sell) / totalVol) * 0.04 : 0;

  const nextLog = logRatio * (1 - MEAN_REVERSION) + sigma * normalRandom() - 0.5 * sigma * sigma + pressure;
  const raw = stock.basePrice * Math.exp(nextLog);
  // Nie NaN/Infinity zurückgeben – im Zweifel Basispreis
  return cleanPrice(stock, raw);
}

function runTick() {
  const now = Date.now();
  ticksSinceHistory += 1;
  const newPoint = ticksSinceHistory >= HISTORY_EVERY_TICKS;
  if (newPoint) ticksSinceHistory = 0;
  STOCKS.forEach(stock => {
    const entry = cache[stock.id];
    if (!entry) return;

    const price = nextPrice(stock, entry.price, entry.buyVol, entry.sellVol);
    // Start a new point every HISTORY_EVERY_TICKS ticks, otherwise keep the last point at the live price
    const history = newPoint || !entry.history.length
      ? [...entry.history.slice(-(MAX_HISTORY - 1)), price]
      : [...entry.history.slice(0, -1), price];

    cache[stock.id] = { price, history, buyVol: 0, sellVol: 0, lastUpdated: now };

    db.run(
      'UPDATE stock_market SET price=?, history=?, buy_volume=0, sell_volume=0, last_updated=? WHERE stock_id=?',
      [price, JSON.stringify(history), now, stock.id]
    );
  });
  resetUserTickVolumes(now);
  console.log('[Börse] Kurse aktualisiert:', new Date().toISOString());
}

function initMarket() {
  db.all('SELECT * FROM stock_market', [], (err, rows) => {
    if (err) { console.error('[Börse] DB read error:', err); return; }

    const now = Date.now();
    const inDb = new Set((rows || []).map(r => r.stock_id));

    // Load existing data into cache – unbekannte Zeilen ignorieren, kaputte Werte reparieren und zurückschreiben
    (rows || []).forEach(row => {
      const stock = STOCK_BY_ID.get(row.stock_id);
      if (!stock) return;
      const { entry, repaired } = repairEntry(stock, row);
      cache[row.stock_id] = entry;
      if (repaired) {
        console.warn(`[Börse] Ungültige Werte für ${row.stock_id} repariert.`);
        db.run(
          'UPDATE stock_market SET price=?, history=?, buy_volume=?, sell_volume=? WHERE stock_id=?',
          [entry.price, JSON.stringify(entry.history), entry.buyVol, entry.sellVol, row.stock_id]
        );
      }
    });

    // Insert any new stocks not yet in DB
    const toInsert = STOCKS.filter(s => !inDb.has(s.id));
    toInsert.forEach(s => {
      const initPrice = s.basePrice * (1 + (Math.random() - 0.5) * 0.2);
      const history = [initPrice];
      cache[s.id] = { price: initPrice, history, buyVol: 0, sellVol: 0, lastUpdated: now };
      db.run(
        'INSERT OR IGNORE INTO stock_market (stock_id, price, history, buy_volume, sell_volume, last_updated) VALUES (?,?,?,0,0,?)',
        [s.id, initPrice, JSON.stringify(history), now]
      );
    });

    // Determine next tick time: align to the last tick across all stocks
    const oldestUpdate = Math.min(...STOCKS.map(s => cache[s.id]?.lastUpdated || 0));
    const elapsed = now - oldestUpdate;

    if (elapsed >= UPDATE_INTERVAL_MS || oldestUpdate === 0) {
      // Overdue — tick immediately
      runTick();
      setInterval(runTick, UPDATE_INTERVAL_MS).unref();
    } else {
      // Wait until next scheduled tick, then tick regularly
      const delay = UPDATE_INTERVAL_MS - elapsed;
      setTimeout(() => {
        runTick();
        setInterval(runTick, UPDATE_INTERVAL_MS).unref();
      }, delay).unref();
    }

    console.log('[Börse] Markt initialisiert. Nächstes Update in', Math.round((UPDATE_INTERVAL_MS - (now - oldestUpdate)) / 1000) + 's');
  });
}

function getState() {
  const prices = {}, history = {};
  let lastUpdated = 0;
  STOCKS.forEach(s => {
    const e = cache[s.id];
    if (e) {
      prices[s.id] = e.price;
      history[s.id] = e.history;
      if (e.lastUpdated > lastUpdated) lastUpdated = e.lastUpdated;
    }
  });
  return { prices, history, lastUpdated };
}

// Liefert true, wenn der Trade gezählt wurde
function recordTrade(stockId, shares, direction) {
  if (!isValidStockId(stockId) || !isValidShares(shares)) return false;
  const entry = cache[stockId];
  if (!entry) return false;
  if (direction === 'buy') {
    entry.buyVol = Math.min(MAX_VOLUME_PER_TICK, entry.buyVol + shares);
    db.run('UPDATE stock_market SET buy_volume = ? WHERE stock_id = ?', [entry.buyVol, stockId]);
    return true;
  }
  if (direction === 'sell') {
    entry.sellVol = Math.min(MAX_VOLUME_PER_TICK, entry.sellVol + shares);
    db.run('UPDATE stock_market SET sell_volume = ? WHERE stock_id = ?', [entry.sellVol, stockId]);
    return true;
  }
  return false;
}

// ── Je-Nutzer-Buchführung (Fund 9) ──────────────────────────────────────────
// base: Depot aus dem letzten gespeicherten Spielstand (null = noch nicht geladen); delta: Trades seit diesem Save;
// tick: gehandelte Stück je Aktie im laufenden Tick. Nur im Speicher – nach einem Neustart gilt wieder der Save.
const userBook = new Map();

function userEntry(userId) {
  let entry = userBook.get(userId);
  if (!entry) {
    entry = { base: null, delta: Object.create(null), tick: Object.create(null), lastUsed: Date.now() };
    userBook.set(userId, entry);
  }
  return entry;
}

function cleanHoldings(stocks) {
  const out = Object.create(null);
  if (!stocks || typeof stocks !== 'object') return out;
  for (const stock of STOCKS) {
    const n = stocks[stock.id];
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) out[stock.id] = Math.floor(n);
  }
  return out;
}

// Nach jedem angenommenen Save (routes/game.js): Depot übernehmen, Trades seit dem Save verwerfen
function setSavedHoldings(userId, stocks) {
  const entry = userEntry(userId);
  entry.base = cleanHoldings(stocks);
  entry.delta = Object.create(null);
}

function hasSavedHoldings(userId) {
  return Boolean(userBook.get(userId)?.base);
}

function ownedShares(userId, stockId) {
  const entry = userBook.get(userId);
  if (!entry || !entry.base) return 0;
  return (entry.base[stockId] || 0) + (entry.delta[stockId] || 0);
}

// Prüft Tick-Limit und Depot und zählt den Trade. { ok } oder { ok: false, status, error }
function recordUserTrade(userId, stockId, shares, direction) {
  if (!isValidStockId(stockId) || !isValidShares(shares)) return { ok: false, status: 400, error: 'Ungültiger Trade.' };
  const entry = userEntry(userId);
  entry.lastUsed = Date.now();
  const used = entry.tick[stockId] || 0;
  if (used + shares > MAX_USER_SHARES_PER_TICK) {
    return { ok: false, status: 429, error: `Handelslimit erreicht: höchstens ${MAX_USER_SHARES_PER_TICK} Aktien je Kurs-Tick.` };
  }
  if (direction === 'sell' && shares > ownedShares(userId, stockId)) {
    return { ok: false, status: 400, error: 'Nicht genug Aktien im Depot.' };
  }
  if (!recordTrade(stockId, shares, direction)) return { ok: false, status: 503, error: 'Börse nicht bereit.' };
  entry.tick[stockId] = used + shares;
  entry.delta[stockId] = (entry.delta[stockId] || 0) + (direction === 'buy' ? shares : -shares);
  return { ok: true };
}

function resetUserTickVolumes(now = Date.now()) {
  for (const [userId, entry] of userBook) {
    if (now - entry.lastUsed > USER_BOOK_IDLE_MS) userBook.delete(userId);
    else entry.tick = Object.create(null);
  }
}

module.exports = {
  initMarket, getState, recordTrade, isValidStockId, isValidShares, nextPrice, repairEntry,
  recordUserTrade, setSavedHoldings, hasSavedHoldings, resetUserTickVolumes, runTick,
  STOCKS, MAX_SHARES_PER_TRADE, MAX_USER_SHARES_PER_TICK, MAX_VOLUME_PER_TICK,
  _userBook: userBook,
  _cache: cache,
};
