const express = require('express');
const router = express.Router();
const { optionalAuth } = require('../lib/auth');
const { getState, recordTrade, isValidStockId, isValidShares, MAX_SHARES_PER_TRADE } = require('../lib/stockMarket');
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

  recordTrade(stockId, shares, direction);
  res.json({ ok: true });
});

module.exports = router;
