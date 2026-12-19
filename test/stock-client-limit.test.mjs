// Fix-Welle 2, Fund 9 (Client): Max-Kauf/Alle-Verkauf bleiben im Server-Limit je Trade
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { state, setState } = await import('../src/store/gameState.js');
const { renderTabContent } = await import('../src/components/renderers.js');
const { buyStock, sellStock, MAX_SHARES_PER_TRADE } = await import('../src/engine/stocks.js');
const { AstraforgeAPI } = await import('../src/lib/api-client.js');

test('Max-Button und Trades sind auf MAX_SHARES_PER_TRADE begrenzt', async () => {
  assert.equal(MAX_SHARES_PER_TRADE, 100_000);
  const sent = [];
  AstraforgeAPI.token = 'tok';
  AstraforgeAPI._request = async (endpoint, method, body) => { sent.push(body); return { ok: true }; };
  setState('techs', [...new Set([...state.techs, 'stock_exchange', 'freelance_platform'])]);
  setState('resources', 'energy', 1e30);
  setState('selectedTab', 'market');
  const html = renderTabContent();
  const shares = [...html.matchAll(/data-action="buy-stock"[^>]*data-shares="(\d+(?:\.\d+)?(?:e\+\d+)?)"/g)].map(m => Number(m[1]));
  assert.ok(shares.length >= 4, "Kauf-Buttons gerendert");
  assert.ok(Math.max(...shares) <= MAX_SHARES_PER_TRADE, `Max-Kauf ${Math.max(...shares)}`);

  assert.equal(buyStock('stk_scrap', 1e9), true);
  assert.equal(state.stocks.stk_scrap, MAX_SHARES_PER_TRADE);
  assert.equal(sent.at(-1).shares, MAX_SHARES_PER_TRADE);
  assert.equal(buyStock('stk_scrap', MAX_SHARES_PER_TRADE), true);
  assert.equal(sellStock('stk_scrap', 1e12), true);
  assert.equal(sent.at(-1).shares, MAX_SHARES_PER_TRADE);
  assert.equal(state.stocks.stk_scrap, MAX_SHARES_PER_TRADE);
  assert.ok(sent.every(b => Number.isSafeInteger(b.shares) && b.shares <= MAX_SHARES_PER_TRADE));
});
