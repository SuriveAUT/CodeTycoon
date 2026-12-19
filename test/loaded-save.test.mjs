// Fix-Welle 5, B3/B4: Übernahme eines geladenen Stands mit dem echten Store.
//   B3: erst die Abwesenheit seit dem lastSave des Stands nachrechnen, dann speichern (lastSave = jetzt).
//   B4: der Store wird vollständig ersetzt, nicht zusammengeführt (leeres Depot ersetzt ein volles).
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { getTabLock } = await import('../src/lib/tabLock.js');
const { state, setState, snapshotState, replaceState, saveState, ACTIVE_SLOT } = await import('../src/store/gameState.js');
const { applyLoadedSave, prepareLoadedSave } = await import('../src/store/loadedSave.js');
const { adoptLocalSave } = await import('../src/lib/logoutFlow.js');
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

// Fix-Welle 6: Import/Übernahme rechnet den Offline-Ertrag VOR dem Hochladen nach; hochgeladen und übernommen wird
// genau dieser Stand. Der laufende Spielstand bleibt bis zur Bestätigung unverändert.
function awaySave() {
  const remote = clone(snapshotState());
  remote.buildings = { ...remote.buildings, intern: 25 };
  remote.resources = { ...remote.resources, scrap: 0 };
  remote.stats.lastSave = Date.now() - 2 * 3600 * 1000;
  return remote;
}

test('Import: prepareLoadedSave rechnet den Offline-Ertrag nach, ohne den laufenden Stand zu verändern', () => {
  setState('resources', 'scrap', 12345);
  setState('stats', 'lastSave', Date.now() - 1000);
  const before = clone(snapshotState());
  const prepared = prepareLoadedSave(awaySave());
  assert.ok(prepared.offline && prepared.offline.elapsed >= 7000, `Abwesenheit des importierten Stands: ${prepared.offline?.elapsed}`);
  assert.ok(prepared.save.resources.scrap > 0, `Offline-Ertrag im vorbereiteten Stand: ${prepared.save.resources.scrap}`);
  assert.ok(Date.now() - prepared.save.stats.lastSave < 5000, 'lastSave = jetzt, nach dem Nachrechnen');
  assert.deepEqual(clone(snapshotState()), before, 'laufender Stand unverändert');
  // Übernahme ohne zweites Nachrechnen: genau der vorbereitete Stand
  const r = applyLoadedSave(clone(prepared.save), { force: true, catchUp: false });
  assert.equal(r.offline, null);
  assert.equal(state.resources.scrap, prepared.save.resources.scrap);
});

test('Übernahme: hochgeladen wird der Stand MIT Offline-Ertrag, übernommen derselbe, Quelle erst danach entfernt', async () => {
  const away = awaySave();
  const order = [];
  let uploaded = null;
  let appliedLocal = null;
  const r = await adoptLocalSave({
    entry: { key: 'codetycoon_save:guest' },
    confirm: async () => true,
    readSave: () => clone(away),
    prepare: (raw) => prepareLoadedSave(raw).save,
    backupCurrent: () => true,
    upload: async (save) => { order.push('upload'); uploaded = save; return { revision: 2 }; },
    applyLocal: (save) => { order.push('apply'); appliedLocal = save; return true; },
    removeSource: () => { order.push('remove'); },
  });
  assert.equal(r.outcome, 'adopted');
  assert.deepEqual(order, ['upload', 'apply', 'remove']);
  assert.ok(uploaded.resources.scrap > 0, `hochgeladener Stand enthält den Offline-Ertrag: ${uploaded.resources.scrap}`);
  assert.equal(appliedLocal, uploaded, 'derselbe Stand wird übernommen');
});

test('Übernahme ohne Bestätigung einer Revision: kein Erfolg, Quelle bleibt', async () => {
  let removed = false;
  const r = await adoptLocalSave({
    entry: { key: 'codetycoon_save:guest' },
    confirm: async () => true,
    readSave: () => clone(awaySave()),
    prepare: (raw) => raw,
    backupCurrent: () => true,
    upload: async () => ({ unchanged: true }),
    applyLocal: () => true,
    removeSource: () => { removed = true; },
  });
  assert.equal(r.outcome, 'upload-failed');
  assert.equal(removed, false);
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
