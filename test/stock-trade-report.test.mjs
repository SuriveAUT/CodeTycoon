// Fix-Welle 3, Fund 7: lokaler Handel ≠ bestätigter Kurseinfluss. Lehnt der Server die Kursmeldung ab, sieht der
// Spieler das (Rückmeldung + Hinweis im Börsen-Tab) statt einer stillen Erfolgsmeldung.
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { state, setState } = await import('../src/store/gameState.js');
const { renderTabContent } = await import('../src/components/renderers.js');
const { buyStock, sellStock } = await import('../src/engine/stocks.js');
const { AstraforgeAPI } = await import('../src/lib/api-client.js');

function marketReady() {
  setState('techs', [...new Set([...state.techs, 'stock_exchange', 'freelance_platform'])]);
  setState('resources', 'energy', 1e12);
  setState('selectedTab', 'market');
}

test('recordStockTrade meldet Ablehnung, Bestätigung und Gast-Handel unterscheidbar', async () => {
  AstraforgeAPI.token = null;
  assert.deepEqual(await AstraforgeAPI.recordStockTrade('stk_scrap', 1, 'buy'), { status: 'local' });
  AstraforgeAPI.token = 'tok';
  AstraforgeAPI._request = async () => ({ ok: true });
  assert.deepEqual(await AstraforgeAPI.recordStockTrade('stk_scrap', 1, 'buy'), { status: 'confirmed' });
  AstraforgeAPI._request = async () => { const e = new Error('Handelsvolumen-Limit erreicht.'); e.status = 429; throw e; };
  const r = await AstraforgeAPI.recordStockTrade('stk_scrap', 1, 'buy');
  assert.equal(r.status, 'rejected');
  assert.equal(r.error, 'Handelsvolumen-Limit erreicht.');
  assert.equal(r.httpStatus, 429);
});

test('Abgelehnte Kursmeldung: Handel bleibt lokal gebucht, Rückmeldung und Börsen-Tab zeigen die Ablehnung', async () => {
  marketReady();
  AstraforgeAPI.token = 'tok';
  AstraforgeAPI._request = async () => { const e = new Error('Verkauf übersteigt dein Depot.'); e.status = 400; throw e; };
  const before = state.stocks?.stk_scrap || 0;
  const report = await new Promise((resolve) => assert.equal(buyStock('stk_scrap', 3, resolve), true));
  assert.equal(state.stocks.stk_scrap, before + 3, 'lokal gebucht');
  assert.equal(report.status, 'rejected');
  assert.match(report.error, /Depot/);
  assert.equal(state.stockMarket.lastTrade.status, 'rejected');
  const html = renderTabContent();
  assert.match(html, /data-trade-status="rejected"/);
  assert.match(html, /Kurseinfluss vom Server abgelehnt/);
  assert.match(html, /Verkauf übersteigt dein Depot\./);
});

test('Bestätigte Kursmeldung und Gast-Handel werden anders angezeigt', async () => {
  marketReady();
  AstraforgeAPI.token = 'tok';
  AstraforgeAPI._request = async () => ({ ok: true });
  const report = await new Promise((resolve) => buyStock('stk_scrap', 1, resolve));
  assert.equal(report.status, 'confirmed');
  assert.match(renderTabContent(), /Kurseinfluss vom Server bestätigt/);

  AstraforgeAPI.token = null;
  const guest = await new Promise((resolve) => sellStock('stk_scrap', 1, resolve));
  assert.equal(guest.status, 'local');
  const html = renderTabContent();
  assert.match(html, /data-trade-status="local"/);
  assert.doesNotMatch(html, /Kurseinfluss vom Server bestätigt/);
});

test('Während die Meldung läuft, steht der Handel als „wird gemeldet“ da (kein vorzeitiger Erfolg)', async () => {
  marketReady();
  AstraforgeAPI.token = 'tok';
  let release;
  AstraforgeAPI._request = () => new Promise((resolve) => { release = () => resolve({ ok: true }); });
  const done = new Promise((resolve) => buyStock('stk_scrap', 1, resolve));
  assert.equal(state.stockMarket.lastTrade.status, 'pending');
  assert.match(renderTabContent(), /wird an den Server gemeldet/);
  release();
  assert.equal((await done).status, 'confirmed');
});

// Fix-Welle 4, Fund B3: keine Antwort (Netz, Zeitüberschreitung) heißt „Bestätigung unbekannt“, nicht „abgelehnt“
test('Netzfehler bei der Kursmeldung: Status „unbekannt“ statt „abgelehnt“', async () => {
  marketReady();
  AstraforgeAPI.token = 'tok';
  AstraforgeAPI._request = async () => { throw new TypeError('fetch failed'); };
  const direct = await AstraforgeAPI.recordStockTrade('stk_scrap', 1, 'buy');
  assert.equal(direct.status, 'unknown');
  assert.equal(direct.httpStatus, 0);
  const report = await new Promise((resolve) => assert.equal(buyStock('stk_scrap', 1, resolve), true));
  assert.equal(report.status, 'unknown');
  const html = renderTabContent();
  assert.match(html, /data-trade-status="unknown"/);
  assert.match(html, /Bestätigung unbekannt/);
  assert.doesNotMatch(html, /abgelehnt/);
});
