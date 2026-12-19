// CT-N3: Börse – shares als positive Ganzzahl mit Obergrenze, nur bekannte Aktien, NaN/Infinity unmöglich,
// kaputte Werte aus der DB werden beim Laden repariert.
const { startApp } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');

let ctx;
let user;
let market;
test.before(async () => {
  ctx = await startApp();
  market = require('../lib/stockMarket');
  // Cache wie nach initMarket befüllen (ohne Timer)
  for (const s of market.STOCKS) market._cache[s.id] = { price: s.basePrice, history: [s.basePrice], buyVol: 0, sellVol: 0, lastUpdated: Date.now() };
  user = await ctx.createUser('trader1');
});
test.after(() => ctx.close());

const trade = (body) => ctx.api('POST', '/api/stocks/trade', { token: user.token, body, headers: { 'X-Forwarded-For': '203.0.113.99' } });

test('ungültige Stückzahlen werden abgewiesen', async () => {
  for (const shares of [0, -1, 1.5, 1e308, Number.MAX_SAFE_INTEGER, market.MAX_SHARES_PER_TRADE + 1, '5', null]) {
    const r = await trade({ stockId: 'stk_scrap', shares, direction: 'buy' });
    assert.equal(r.status, 400, `shares=${shares} → ${r.status}`);
  }
  // NaN/Infinity kommen per JSON als null bzw. über 1e400 → Infinity an
  const inf = await fetch(`${ctx.base}/api/stocks/trade`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
    body: '{"stockId":"stk_scrap","shares":1e400,"direction":"buy"}',
  });
  assert.equal(inf.status, 400);
  assert.equal(market._cache.stk_scrap.buyVol, 0);
});

test('unbekannte Aktie und __proto__ werden abgewiesen, Object.prototype bleibt sauber', async () => {
  for (const stockId of ['__proto__', 'constructor', 'stk_nope', 42]) {
    const r = await trade({ stockId, shares: 5, direction: 'buy' });
    assert.equal(r.status, 400, `stockId=${stockId}`);
  }
  assert.equal(Object.prototype.buyVol, undefined);
  assert.equal({}.buyVol, undefined);
});

test('gültiger Trade zählt, Volumen bleibt endlich und gedeckelt', async () => {
  const r = await trade({ stockId: 'stk_energy', shares: 10, direction: 'buy' });
  assert.equal(r.status, 200);
  assert.equal(market._cache.stk_energy.buyVol, 10);
  for (let i = 0; i < 5; i++) market.recordTrade('stk_energy', market.MAX_SHARES_PER_TRADE, 'buy');
  market._cache.stk_energy.buyVol = market.MAX_VOLUME_PER_TICK;
  market.recordTrade('stk_energy', market.MAX_SHARES_PER_TRADE, 'buy');
  assert.equal(market._cache.stk_energy.buyVol, market.MAX_VOLUME_PER_TICK);
});

test('nextPrice liefert nie NaN/Infinity, auch bei kaputten Eingaben', () => {
  const stock = market.STOCKS[0];
  for (const [price, buy, sell] of [[NaN, 0, 0], [Infinity, 1, 0], [stock.basePrice, Infinity, Infinity], [stock.basePrice, NaN, 1], [-5, 0, 0]]) {
    const p = market.nextPrice(stock, price, buy, sell);
    assert.ok(Number.isFinite(p) && p > 0, `price=${price} buy=${buy} sell=${sell} → ${p}`);
  }
});

test('bestehende NaN/Infinity-Werte aus der DB werden beim Laden repariert', () => {
  const stock = market.STOCKS[0];
  const { entry, repaired } = market.repairEntry(stock, {
    price: null, history: JSON.stringify([null, 'x', 60, Infinity]), buy_volume: Infinity, sell_volume: NaN, last_updated: 5,
  });
  assert.equal(repaired, true);
  assert.equal(entry.price, stock.basePrice);
  assert.deepEqual(entry.history, [60]);
  assert.equal(entry.buyVol, 0);
  assert.equal(entry.sellVol, 0);
  const ok = market.repairEntry(stock, { price: 55, history: '[50,55]', buy_volume: 3, sell_volume: 0, last_updated: 5 });
  assert.equal(ok.repaired, false);
  assert.equal(ok.entry.price, 55);
});

test('initMarket repariert eine kaputte Zeile in der DB', async () => {
  const run = (sql, p = []) => new Promise((res, rej) => ctx.db.run(sql, p, (e) => (e ? rej(e) : res())));
  const get = (sql, p = []) => new Promise((res, rej) => ctx.db.get(sql, p, (e, r) => (e ? rej(e) : res(r))));
  await run('DELETE FROM stock_market');
  await run("INSERT INTO stock_market (stock_id, price, history, buy_volume, sell_volume, last_updated) VALUES ('stk_scrap', 9e999, '[null]', 9e999, 0, ?)", [Date.now()]);
  market.initMarket();
  // initMarket läuft asynchron über db.all; auf die Reparatur warten
  for (let i = 0; i < 50; i++) {
    const row = await get("SELECT price, buy_volume FROM stock_market WHERE stock_id = 'stk_scrap'");
    if (Number.isFinite(row.price) && row.buy_volume === 0) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const row = await get("SELECT price, history, buy_volume FROM stock_market WHERE stock_id = 'stk_scrap'");
  assert.ok(Number.isFinite(row.price), `price=${row.price}`);
  assert.equal(row.buy_volume, 0);
  assert.ok(Number.isFinite(market._cache.stk_scrap.price));
});
