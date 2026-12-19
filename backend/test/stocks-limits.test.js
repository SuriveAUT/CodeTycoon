// Fix-Welle 2, Fund 9: Je Nutzer, Aktie und Tick begrenztes Volumen; Verkäufe nur aus dem Depot
const { startApp } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/client-saves.json');

let ctx;
let market;
let ip = 1;
test.before(async () => {
  ctx = await startApp();
  market = require('../lib/stockMarket');
  for (const s of market.STOCKS) market._cache[s.id] = { price: s.basePrice, history: [s.basePrice], buyVol: 0, sellVol: 0, lastUpdated: Date.now() };
});
test.after(() => ctx.close());

const trade = (token, stockId, shares, direction) =>
  ctx.api('POST', '/api/stocks/trade', { token, body: { stockId, shares, direction }, headers: { 'X-Forwarded-For': `203.0.113.${ip++}` } });

test('Pro Nutzer und Tick zählen höchstens MAX_USER_SHARES_PER_TICK Aktien je Kurs', async () => {
  const a = await ctx.createUser('flutA');
  const b = await ctx.createUser('flutB');
  const before = market._cache.stk_alloy.buyVol;
  assert.equal((await trade(a.token, 'stk_alloy', market.MAX_USER_SHARES_PER_TICK, 'buy')).status, 200);
  const blocked = await trade(a.token, 'stk_alloy', 1, 'buy');
  assert.equal(blocked.status, 429, blocked.text);
  assert.equal(market._cache.stk_alloy.buyVol - before, market.MAX_USER_SHARES_PER_TICK, 'abgelehnter Trade zählt nicht');
  // andere Aktie und anderer Nutzer sind unabhängig
  assert.equal((await trade(a.token, 'stk_data', 10, 'buy')).status, 200);
  assert.equal((await trade(b.token, 'stk_alloy', 10, 'buy')).status, 200);
  // nächster Tick: wieder frei
  market.resetUserTickVolumes();
  assert.equal((await trade(a.token, 'stk_alloy', 1, 'buy')).status, 200);
});

test('Client-Max und Server-Limit sind gleich (Max-Kauf wird nie abgewiesen)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'src', 'data', 'stocks.js'), 'utf8');
  const m = src.match(/export const MAX_SHARES_PER_TRADE = ([\d_]+);/);
  assert.ok(m, 'MAX_SHARES_PER_TRADE fehlt im Client');
  const client = Number(m[1].replace(/_/g, ''));
  assert.equal(client, market.MAX_SHARES_PER_TRADE);
  assert.ok(client <= market.MAX_USER_SHARES_PER_TICK);
});

test('Verkauf ohne Depot wird abgewiesen; gekaufte Aktien lassen sich verkaufen', async () => {
  const u = await ctx.createUser('leerverkauf');
  const naked = await trade(u.token, 'stk_relics', 1000, 'sell');
  assert.equal(naked.status, 400);
  assert.match(naked.json.error, /Depot/);
  assert.equal((await trade(u.token, 'stk_relics', 50, 'buy')).status, 200);
  assert.equal((await trade(u.token, 'stk_relics', 50, 'sell')).status, 200);
  assert.equal((await trade(u.token, 'stk_relics', 1, 'sell')).status, 400);
});

test('Depot kommt aus dem gespeicherten Spielstand (auch nach Neustart des Prozesses)', async () => {
  const u = await ctx.createUser('depotler');
  const save = structuredClone(fixtures.midgame);
  save.stocks = { ...(save.stocks || {}), stk_research: 300 };
  const s = await ctx.api('POST', '/api/game/save', { token: u.token, body: { baseRevision: 0, gameData: save } });
  assert.equal(s.status, 200, s.text);
  assert.equal((await trade(u.token, 'stk_research', 300, 'sell')).status, 200);
  assert.equal((await trade(u.token, 'stk_research', 1, 'sell')).status, 400);
  // Buchführung weg (Neustart): Depot wird aus der DB gelesen
  market._userBook.clear();
  assert.equal((await trade(u.token, 'stk_research', 300, 'sell')).status, 200);
});
