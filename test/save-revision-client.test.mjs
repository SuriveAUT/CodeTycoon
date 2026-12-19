// Fix-Welle 6: Client-Seite der Server-Revision (Compare-and-Swap).
//   - Explizite Uploads (Import, Übernahme) werden nie durch einen Autosave ersetzt und gelten erst als erfolgreich,
//     wenn der Server genau ihren Snapshot bestätigt.
//   - Ein veralteter Lokalstand bekommt einen Konflikt (409) statt die Cloud zu überschreiben.
//   - Antworten zählen nur mit dem Token, mit dem gesendet wurde, im aktiven Tab und in einer lebenden Sitzung.
//   - Wird die App während des Start-Loads abgebaut, startet nichts mehr.
import { createMemoryStorage } from './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { createSaveSession, CloudSyncError } = await import('../src/lib/saveSession.js');
const { writeSlot, readSlotMeta, SLOT_META_PREFIX } = await import('../src/lib/saveSlots.js');
const { startAfterCloudLoad } = await import('../src/lib/mountGuard.js');

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const USER_OF = { tokA: '7', tokA2: '7', tokB: '8' };

// Fake-API mit steuerbaren Antworten: jede Anfrage wartet, bis der Test sie beantwortet
function fakeApi({ cloud = { owner: 'cloud', stats: { lastSave: 5 } }, revision = 1 } = {}) {
  const server = { cloud, revision };
  const saves = [];
  const loads = [];
  return {
    token: 'tokA',
    server, saves, loads,
    isLoggedIn() { return Boolean(this.token); },
    currentUserId() { return USER_OF[this.token] || null; },
    logout() { this.token = null; },
    loadGame() {
      return new Promise((resolve) => loads.push({
        respond: () => resolve({ gameData: server.cloud, revision: server.revision, account: { id: 7 } }),
      }));
    },
    saveGame(snapshot, baseRevision) {
      return new Promise((resolve, reject) => saves.push({
        snapshot, baseRevision,
        // wie backend/routes/game.js: nur mit passender Revision schreiben
        respond() {
          if (baseRevision !== server.revision) {
            const err = new Error('Konflikt');
            err.status = 409;
            err.data = { code: 'revision-conflict', revision: server.revision, gameData: server.cloud };
            return reject(err);
          }
          server.cloud = snapshot;
          server.revision += 1;
          resolve({ ok: true, revision: server.revision });
        },
      }));
    },
  };
}

function makeSession(api, { storage = createMemoryStorage(), isActive = () => true } = {}) {
  let clock = 1_000_000;
  const session = createSaveSession({ api, storage, now: () => clock, isActive, wait: async () => {} });
  return { session, storage, tick: (ms) => { clock += ms; } };
}

async function readySession(api, opts) {
  const s = makeSession(api, opts);
  const r = s.session.reconcile(() => true);
  await flush();
  api.loads.shift().respond();
  assert.equal((await r).outcome, 'ready');
  return s;
}

test('Autosave neben Import: der Import gilt erst nach Bestätigung genau seines Stands, kein Autosave ersetzt ihn', async () => {
  const api = fakeApi();
  const { session, storage, tick } = await readySession(api);
  tick(60_000);
  assert.equal(session.maybeUpload({ owner: 'autosave-A', stats: { lastSave: 10 } }), true);
  await flush();
  assert.equal(api.saves.length, 1);

  const imported = { owner: 'import', stats: { lastSave: 20 } };
  let settled = null;
  const explicit = session.uploadExplicit(imported);
  explicit.then(r => { settled = r; }, e => { settled = e; });

  // Autosave während der Import wartet: wird nicht angenommen, ersetzt nichts
  tick(31_000);
  assert.equal(session.maybeUpload({ owner: 'autosave-B', stats: { lastSave: 30 } }), false);
  await assert.rejects(session.upload({ owner: 'jetzt-speichern', stats: { lastSave: 31 } }), (e) => e.code === 'explicit-pending');

  api.saves.shift().respond();   // Autosave A bestätigt (Revision 2)
  await flush();
  assert.equal(settled, null, 'Import ist nach der Bestätigung des Autosaves noch NICHT erfolgreich');
  assert.equal(api.saves.length, 1);
  assert.equal(api.saves[0].snapshot.owner, 'import', 'genau der Import-Stand wird gesendet');
  assert.equal(api.saves[0].baseRevision, 2);

  api.saves.shift().respond();   // Import bestätigt (Revision 3)
  assert.deepEqual(await explicit, { revision: 3 });
  assert.equal(api.server.cloud.owner, 'import');
  assert.equal(api.saves.length, 0, 'kein Autosave hinterher');
  assert.equal(readSlotMeta('account:7', storage).revision, 3, 'bestätigte Revision gespeichert');
});

test('Expliziter Upload mit Konflikt: kein Erfolg, Cloud unverändert', async () => {
  const api = fakeApi();
  const { session } = await readySession(api);
  api.server.revision = 5;   // anderes Gerät hat inzwischen gespeichert
  api.server.cloud = { owner: 'anderes-geraet', stats: { lastSave: 50 } };
  const explicit = session.uploadExplicit({ owner: 'import', stats: { lastSave: 20 } });
  await flush();
  api.saves.shift().respond();
  await assert.rejects(explicit, (e) => e instanceof CloudSyncError && e.code === 'conflict');
  assert.equal(api.server.cloud.owner, 'anderes-geraet');
});

test('Veralteter Lokalstand: Konflikt statt Überschreiben, „Behalten“ sendet mit der aktuellen Revision', async () => {
  const storage = createMemoryStorage();
  // Lokal zuletzt auf Revision 1 bestätigt, danach weitergespielt (lastSave neuer als der Cloud-Stand)
  writeSlot('account:7', { owner: 'lokal', stats: { lastSave: 2000 } }, storage);
  storage.setItem(SLOT_META_PREFIX + 'account:7', JSON.stringify({ reconciledAt: 1, revision: 1 }));
  const api = fakeApi({ cloud: { owner: 'anderes-geraet', stats: { lastSave: 1500 } }, revision: 2 });
  const { session, tick } = makeSession(api, { storage });
  const conflicts = [];
  session.setConflictHandler((c) => conflicts.push(c));
  let applied = 0;
  const r = session.reconcile((save, { force }) => { if (force || save.stats.lastSave > 2000) { applied++; return true; } return false; });
  await flush();
  api.loads.shift().respond();
  assert.equal((await r).outcome, 'ready');
  assert.equal(applied, 0, 'lokal ist neuer und bleibt');

  tick(60_000);
  assert.equal(session.maybeUpload({ owner: 'lokal', stats: { lastSave: 2100 } }, () => {}), true);
  await flush();
  assert.equal(api.saves[0].baseRevision, 1, 'sendet die zuletzt bestätigte Revision');
  api.saves.shift().respond();
  await flush();
  assert.equal(api.server.cloud.owner, 'anderes-geraet', 'Cloud NICHT überschrieben');
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].revision, 2);
  assert.equal(conflicts[0].cloud.owner, 'anderes-geraet');
  assert.equal(session.canUpload(), false, 'bis zur Entscheidung wird nichts hochgeladen');
  tick(31_000);
  assert.equal(session.maybeUpload({ owner: 'lokal', stats: { lastSave: 2200 } }), false);
  await flush();
  assert.equal(api.saves.length, 0);
  assert.equal(conflicts.length, 2, 'Konflikt wird erneut gemeldet, solange er offen ist');

  const kept = session.keepLocal({ owner: 'lokal', stats: { lastSave: 2300 } });
  await flush();
  assert.equal(api.saves[0].baseRevision, 2, '„Behalten“ sendet mit der aktuellen Cloud-Revision');
  api.saves.shift().respond();
  assert.deepEqual(await kept, { revision: 3 });
  assert.equal(api.server.cloud.owner, 'lokal');
  assert.equal(session.conflict(), null);
  assert.equal(session.canUpload(), true);
});

test('Konflikt: Cloud-Stand übernehmen setzt die Revision der Cloud', async () => {
  const api = fakeApi();
  const { session, storage } = await readySession(api);
  api.server.revision = 4;
  api.server.cloud = { owner: 'anderes-geraet', stats: { lastSave: 50 } };
  const up = session.upload({ owner: 'hier', stats: { lastSave: 40 } });
  await flush();
  api.saves.shift().respond();
  await assert.rejects(up, (e) => e.code === 'conflict');
  let got = null;
  assert.equal(await session.takeCloud((save, o) => { got = { save, o }; return true; }), true);
  assert.equal(got.save.owner, 'anderes-geraet');
  assert.equal(got.o.force, true);
  assert.equal(session.revision(), 4);
  assert.equal(readSlotMeta('account:7', storage).revision, 4);
  assert.equal(session.canUpload(), true);
});

test('Verspätete Upload-Antwort nach Token-Wechsel wird verworfen (keine Revision, keine Metadaten)', async () => {
  const api = fakeApi();
  const { session, storage } = await readySession(api);
  const up = session.upload({ owner: 'anna', stats: { lastSave: 40 } });
  await flush();
  api.token = 'tokA2';   // neu angemeldet (anderer Tab), Antwort kommt erst danach
  api.saves.shift().respond();
  await assert.rejects(up, (e) => e.code === 'stale-response');
  assert.equal(session.revision(), 1, 'Revision nicht aus der verspäteten Antwort übernommen');
  assert.equal(readSlotMeta('account:7', storage).revision, 1);
});

test('Verspätete Load-Antwort nach Token-Wechsel: nichts übernommen, keine Metadaten, Upload bleibt gesperrt', async () => {
  const api = fakeApi();
  const { session, storage } = makeSession(api);
  let applied = 0;
  const r = session.reconcile(() => { applied++; return true; });
  await flush();
  api.token = 'tokB';
  api.loads.shift().respond();
  assert.equal((await r).outcome, 'stale');
  assert.equal(applied, 0);
  assert.equal(storage.getItem(SLOT_META_PREFIX + 'account:7'), null);
  assert.equal(session.canUpload(), false);
});

test('Antwort, nachdem der Tab die Sperre verloren hat, wird verworfen', async () => {
  let active = true;
  const api = fakeApi();
  const { session, storage } = await readySession(api, { isActive: () => active });
  const up = session.upload({ owner: 'anna', stats: { lastSave: 40 } });
  await flush();
  active = false;
  api.saves.shift().respond();
  await assert.rejects(up, (e) => e.code === 'stale-response');
  assert.equal(readSlotMeta('account:7', storage).revision, 1);
});

test('Unmount während des Start-Loads: kein apply, keine Metadaten, keine Timer', async () => {
  const api = fakeApi();
  const { session, storage } = makeSession(api);
  let alive = true;
  let applied = 0;
  let finished = 0;
  let reported = 0;
  const started = startAfterCloudLoad({
    isAccount: true,
    reconcile: () => session.reconcile(() => { applied++; return true; }),
    isAlive: () => alive,
    onResult: () => { reported++; },
    finish: () => { finished++; },
  });
  await flush();
  alive = false;          // App abgebaut (Tab hat die Sperre verloren)
  session.dispose();
  api.loads.shift().respond();
  const r = await started;
  assert.equal(r.aborted, true);
  assert.equal(finished, 0, 'keine Timer/Listener gestartet');
  assert.equal(reported, 0);
  assert.equal(applied, 0, 'Cloud-Stand nicht übernommen');
  assert.equal(storage.getItem(SLOT_META_PREFIX + 'account:7'), null, 'keine Metadaten geschrieben');
  assert.equal(session.canUpload(), false);
  assert.equal(session.writeLocal({ stats: { lastSave: 1 } }), false);
});

test('Start ohne Unmount: finish läuft genau einmal nach dem Load', async () => {
  const api = fakeApi();
  const { session } = makeSession(api);
  let finished = null;
  const started = startAfterCloudLoad({
    isAccount: true, reconcile: () => session.reconcile(() => true), isAlive: () => true, finish: (r) => { finished = r; },
  });
  await flush();
  assert.equal(finished, null, 'nicht vor dem Load');
  api.loads.shift().respond();
  assert.equal((await started).aborted, false);
  assert.equal(finished.outcome, 'ready');
});

test('429 (anderes Gerät hat gerade gespeichert): nach dem Mindestabstand erneut, dann bestätigt', async () => {
  const api = fakeApi();
  const { session } = await readySession(api);
  const realSave = api.saveGame.bind(api);
  let throttled = 1;
  api.saveGame = (snapshot, base) => {
    if (throttled-- > 0) { const e = new Error('Speichert zu schnell.'); e.status = 429; return Promise.reject(e); }
    return realSave(snapshot, base);
  };
  const kept = session.uploadExplicit({ owner: 'behalten', stats: { lastSave: 9 } });
  await flush();
  assert.equal(api.saves.length, 1, 'zweiter Versuch nach 429');
  api.saves.shift().respond();
  assert.deepEqual(await kept, { revision: 2 });
});
