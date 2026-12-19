// Fix-Welle 5, B3/B4: Übernahme eines geladenen Stands mit dem echten Store.
//   B3: erst die Abwesenheit seit dem lastSave des Stands nachrechnen, dann speichern (lastSave = jetzt).
//   B4: der Store wird vollständig ersetzt, nicht zusammengeführt (leeres Depot ersetzt ein volles).
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { getTabLock } = await import('../src/lib/tabLock.js');
const { state, setState, snapshotState, replaceState, saveState, ACTIVE_SLOT } = await import('../src/store/gameState.js');
const { applyLoadedSave } = await import('../src/store/loadedSave.js');
const { slotKey } = await import('../src/lib/saveSlots.js');

test.before(async () => { assert.equal(await getTabLock().acquire(), true); });
test.after(() => getTabLock().release());

const clone = (v) => JSON.parse(JSON.stringify(v));

test('B4: leeres Depot ersetzt ein volles (kein Zusammenführen)', () => {
  setState('stocks', { stk_research: 300, stk_relics: 50 });
  setState('stats', 'lastSave', Date.now() - 1000);
  const remote = clone(snapshotState());
  remote.stocks = {};
  remote.stats.lastSave = Date.now();
  assert.equal(replaceState(remote, { force: true }), true);
  assert.deepEqual(Object.keys(state.stocks), [], 'keine Aktien aus dem alten Stand übrig');
  assert.ok(state.stockMarket && typeof state.stockMarket === 'object', 'Börsenkurse bleiben');
  assert.ok(state.cache && typeof state.cache === 'object', 'Cache bleibt');
});

test('B4: ohne force wird nur ein neuerer Stand übernommen', () => {
  setState('stats', 'lastSave', 5_000);
  const older = clone(snapshotState());
  older.stats.lastSave = 4_000;
  assert.equal(replaceState(older), false);
});

test('B3: Offline-Fortschritt wird vor dem Speichern nachgerechnet, dann lastSave = jetzt', () => {
  const remote = clone(snapshotState());
  remote.buildings = { ...remote.buildings, intern: 25 };
  remote.resources = { ...remote.resources, scrap: 0 };
  const twoHoursAgo = Date.now() - 2 * 3600 * 1000;
  remote.stats.lastSave = twoHoursAgo;
  const r = applyLoadedSave(remote, { force: true });
  assert.ok(r, 'übernommen');
  assert.ok(r.offline && r.offline.elapsed >= 7000, `Abwesenheit seit dem lastSave des Stands: ${r.offline?.elapsed}`);
  assert.ok(state.resources.scrap > 0, `Offline-Ertrag gutgeschrieben: ${state.resources.scrap}`);
  assert.ok(Date.now() - state.stats.lastSave < 5000, 'erst danach lastSave = jetzt');
  assert.equal(r.saved, true);
  const stored = JSON.parse(localStorage.getItem(slotKey(ACTIVE_SLOT)));
  assert.ok(stored.resources.scrap > 0, 'gespeicherter Stand enthält den Offline-Ertrag');
  // Ein zweites Nachholen findet keine Lücke mehr (nichts doppelt)
  const again = applyLoadedSave(clone(stored), { force: true });
  assert.equal(again.offline, null);
});

test('Ohne Ein-Tab-Sperre speichert der Store nichts', () => {
  getTabLock().release();
  try {
    localStorage.removeItem(slotKey(ACTIVE_SLOT));
    assert.equal(saveState(), false);
    assert.equal(localStorage.getItem(slotKey(ACTIVE_SLOT)), null);
  } finally {
    return getTabLock().acquire().then(ok => assert.equal(ok, true));
  }
});
