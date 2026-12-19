const express = require('express');
const router = express.Router();
const { optionalAuth } = require('../lib/auth');
const db = require('../db');
const { getState, recordUserTrade, setSavedHoldings, hasSavedHoldings, isValidStockId, isValidShares, MAX_SHARES_PER_TRADE } = require('../lib/stockMarket');
const { makeRateLimit } = require('../lib/rateLimit');

const limitPrices = makeRateLimit(60, 60 * 1000);  // 60 reads/min (polling)
const limitTrade  = makeRateLimit(120, 60 * 1000); // 120 trades/min

// GET /api/stocks/prices — public, returns current market state
router.get('/prices', limitPrices, (req, res) => {
  res.json(getState());
});

// POST /api/stocks/trade — authenticated; records buy/sell volume to influence next tick
router.post('/trade', optionalAuth, limitTrade, (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Nicht eingeloggt.' });

  const { stockId, shares, direction } = req.body || {};
  // CT-N3: nur bekannte Aktien, Stückzahl als positive ganze Zahl mit Obergrenze (kein NaN/Infinity/1e308)
  if (!isValidStockId(stockId)) {
    return res.status(400).json({ error: 'Unbekannte Aktie.' });
  }
  if (!isValidShares(shares)) {
    return res.status(400).json({ error: `shares muss eine ganze Zahl von 1 bis ${MAX_SHARES_PER_TRADE} sein.` });
  }
  if (direction !== 'buy' && direction !== 'sell') {
    return res.status(400).json({ error: 'direction muss "buy" oder "sell" sein.' });
  }

  // Depot aus dem gespeicherten Spielstand einmal laden (danach Cache + Trades seit dem Save, lib/stockMarket.js)
  const userId = req.user.id;
  const ensureHoldings = hasSavedHoldings(userId)
    ? Promise.resolve()
    : new Promise((resolve, reject) => {
      db.get('SELECT game_save FROM users WHERE id = ?', [userId], (err, row) => {
        if (err) return reject(err);
        let stocks = null;
        try { stocks = row && row.game_save ? JSON.parse(row.game_save).stocks : null; } catch { stocks = null; }
        // Nur setzen, wenn inzwischen kein neuerer Save das Depot übernommen hat
        if (!hasSavedHoldings(userId)) setSavedHoldings(userId, stocks);
        resolve();
      });
    });

  ensureHoldings.then(() => {
    const result = recordUserTrade(userId, stockId, shares, direction);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    res.json({ ok: true });
  }, () => res.status(500).json({ error: 'Database error' }));
});

module.exports = router;
