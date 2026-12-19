// Fix-Welle 5: Ein-Tab-Sperre (A), Single-Flight-Upload (A), 401 nur fürs eigene Token (A),
// Abbruch des Cloud-Abgleichs bei fehlgeschlagener lokaler Sicherung (B2).
import { createMemoryStorage } from './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { createTabLock, OWNER_KEY, STALE_MS } = await import('../src/lib/tabLock.js');
const { createSaveSession, CloudSyncError } = await import('../src/lib/saveSession.js');
const { slotKey, writeSlot, BACKUP_PREFIX, listLocalSaves } = await import('../src/lib/saveSlots.js');
const { AstraforgeAPI } = await import('../src/lib/api-client.js');

const quiet = console.error;
test.before(() => { console.error = () => {}; });
test.after(() => { console.error = quiet; });

// ── Ein-Tab-Sperre ──
// Nachbau der Web-Locks-API (exklusiv, ifAvailable, steal) für einen Browser mit mehreren Tabs
function fakeLockManager() {
  let holder = null;
  return {
    request(name, opts, cb) {
      return new Promise((resolve, reject) => {
        if (holder && opts.ifAvailable) { Promise.resolve(cb(null)).then(resolve, reject); return; }
        if (holder && opts.steal) {
          const old = holder;
          holder = null;
          old.reject(Object.assign(new Error('Lock broken by steal'), { name: 'AbortError' }));
        }
        if (holder) { reject(new Error('Warteschlange im Test nicht nachgebaut')); return; }
        const me = { reject };
        holder = me;
        Promise.resolve(cb({ name })).then((v) => { if (holder === me) holder = null; resolve(v); }, reject);
      });
    },
  };
}
function timers() {
  const list = new Map();
  let next = 1;
  return {
    setTimer: (fn) => { const id = next++; list.set(id, fn); return id; },
    clearTimer: (id) => list.delete(id),
    beat: () => [...list.values()].forEach(fn => fn()),
    get count() { return list.size; },
  };
}
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };

test('Web-Locks: zweiter Tab wird gesperrt, „Hier weiterspielen“ übernimmt, der alte Tab friert ein', async () => {
  const storage = createMemoryStorage();
  const locks = fakeLockManager();
  const t = timers();
  const a = createTabLock({ locks, storage, tabId: 'A', setTimer: t.setTimer, clearTimer: t.clearTimer, wait: async () => {} });
  const b = createTabLock({ locks, storage, tabId: 'B', setTimer: t.setTimer, clearTimer: t.clearTimer, wait: async () => {} });
  assert.equal(await a.acquire(), true);
  assert.equal(a.isActive(), true);
  assert.equal(await b.acquire(), false, 'zweiter Tab spielt nicht');
  assert.equal(b.isActive(), false);
  let lost = 0;
  a.onLost(() => { lost++; });
  assert.equal(await b.takeOver(), true);
  await flush();
  assert.equal(lost, 1, 'alter Tab erfährt den Verlust genau einmal');
  assert.equal(a.isActive(), false, 'alter Tab: kein Speichern, kein Upload');
  assert.equal(b.isActive(), true);
  assert.equal(JSON.parse(storage.getItem(OWNER_KEY)).id, 'B');
  // Reload des aktiven Tabs: Freigabe, dann sofort wieder spielbar
  b.release();
  const b2 = createTabLock({ locks, storage, tabId: 'B2', setTimer: t.setTimer, clearTimer: t.clearTimer, wait: async () => {} });
  assert.equal(await b2.acquire(), true);
});

test('Ohne Web-Locks: Herzschlag im localStorage, Übernahme per Eintrag, storage-Ereignis friert ein', async () => {
  const storage = createMemoryStorage();
  let clock = 1_000_000;
  const t = timers();
  const mk = (id) => createTabLock({ locks: null, storage, tabId: id, now: () => clock, setTimer: t.setTimer, clearTimer: t.clearTimer, wait: async () => {} });
  const a = mk('A');
  const b = mk('B');
  assert.equal(await a.acquire(), true);
  clock += 1000; t.beat();
  assert.equal(await b.acquire(), false, 'frischer Herzschlag eines anderen Tabs sperrt');
  let lost = false;
  a.onLost(() => { lost = true; });
  await b.takeOver();
  a.handleStorageEvent({ key: OWNER_KEY });
  assert.equal(lost, true);
  assert.equal(a.isActive(), false);
  assert.equal(b.isActive(), true);
  // Abgestürzter Tab (kein Herzschlag mehr): nach STALE_MS darf ein neuer Tab spielen
  const c = mk('C');
  clock += STALE_MS + 1;
  b.release = () => {};          // B „stürzt ab“: gibt nichts frei, schlägt nicht mehr
  assert.equal(await c.acquire(), true);
  assert.equal(b.isActive(), false, 'B sieht beim nächsten Blick, dass der Eintrag nicht mehr seiner ist');
});

// ── Speicher-Sitzung im gesperrten Tab, Single-Flight ──
function fakeApi({ userId = '7' } = {}) {
  const calls = [];
  let active = 0;
  let maxActive = 0;
  const pending = [];
  return {
    calls, pending,
    token: 'tok',
    get maxActive() { return maxActive; },
    isLoggedIn: () => true,
    currentUserId: () => userId,
    logout() {},
    async loadGame() { return { gameData: { owner: 'cloud', stats: { lastSave: 5 } }, revision: 1, account: { id: userId } }; },
    saveGame(snapshot, baseRevision) {
      calls.push(snapshot);
      active++; maxActive = Math.max(maxActive, active);
      return new Promise((resolve) => pending.push(() => { active--; resolve({ ok: true, revision: baseRevision + 1 }); }));
    },
  };
}
async function readySession(api, { isActive = () => true, storage = createMemoryStorage(), waits = [] } = {}) {
  let clock = 1_000_000;
  const session = createSaveSession({ api, storage, now: () => clock, isActive, wait: async (ms) => { waits.push(ms); } });
  const r = await session.reconcile(() => true);
  assert.equal(r.outcome, 'ready');
  return { session, storage, tick: (ms) => { clock += ms; } };
}

test('Gesperrter Tab schreibt nichts und lädt nichts hoch', async () => {
  let active = true;
  const api = fakeApi();
  const { session } = await readySession(api, { isActive: () => active });
  active = false;
  assert.equal(session.writeLocal({ stats: { lastSave: 1 } }), false);
  assert.equal(session.isSuspended(), true);
  assert.equal(session.maybeUpload({ stats: { lastSave: 1 } }), false);
  await assert.rejects(session.upload({ stats: { lastSave: 1 } }), (e) => e instanceof CloudSyncError && e.code === 'inactive-tab');
  assert.equal(api.calls.length, 0);
});

test('Single-Flight: Hintergrund- und Logout-Upload desselben Stands = ein Request, nie zwei gleichzeitig', async () => {
  const api = fakeApi();
  const waits = [];
  const { session, tick } = await readySession(api, { waits });
  tick(60_000);
  const snap = { owner: 'anna', stats: { lastSave: 100 } };
  // saveState (Hintergrund) und gleich danach der Logout-/Visibility-Upload mit demselben Stand
  assert.equal(session.maybeUpload(snap), true);
  const logoutUpload = session.upload({ ...snap, stats: { ...snap.stats } });
  await flush();
  assert.equal(api.calls.length, 1, 'derselbe Stand wird nicht doppelt geschickt');
  api.pending.shift()();
  await logoutUpload;
  // Neuerer Stand während eines laufenden Uploads: wartet, dann genau einmal (letzter Stand gewinnt)
  const first = session.upload({ owner: 'anna', stats: { lastSave: 200 } });
  await flush();
  const second = session.upload({ owner: 'anna', stats: { lastSave: 300 } });
  const third = session.upload({ owner: 'anna', stats: { lastSave: 400 } });
  await flush();
  assert.equal(api.calls.length, 2);
  api.pending.shift()();
  await first;
  await flush();
  assert.equal(api.calls.length, 3, 'wartende Uploads zusammengefasst');
  assert.equal(api.calls[2].stats.lastSave, 400, 'nur der neueste wartende Stand');
  api.pending.shift()();
  await Promise.all([second, third]);
  assert.equal(api.maxActive, 1, 'nie zwei Uploads gleichzeitig');
  assert.ok(waits.some(ms => ms > 0), 'Folge-Upload wartet den Server-Mindestabstand ab');
  // Unveränderter Stand wird nicht erneut geschickt
  await session.upload({ owner: 'anna', stats: { lastSave: 400 } });
  assert.equal(api.calls.length, 3);
});

// ── B2 ──
test('Lokale Sicherung vor der Cloud-Übernahme scheitert (Quota): Abgleich bricht ab, Cloud wird nicht übernommen', async () => {
  const storage = createMemoryStorage();
  writeSlot('account:7', { owner: 'lokal-ungesichert', stats: { lastSave: 900 } }, storage);
  const realSet = storage.setItem;
  storage.setItem = (k, v) => { if (k.startsWith(BACKUP_PREFIX)) throw new Error('QuotaExceededError'); return realSet(k, v); };
  const api = fakeApi();
  const session = createSaveSession({ api, storage, now: () => 1_000_000, isActive: () => true, wait: async () => {} });
  let applied = 0;
  const r = await session.reconcile(() => { applied++; return true; });
  assert.equal(r.outcome, 'backup-failed');
  assert.equal(applied, 0, 'Cloud-Stand nicht übernommen');
  assert.equal(r.local.owner, 'lokal-ungesichert', 'Stand für das Export-Angebot');
  assert.match(r.error.message, /nicht sichern/);
  assert.equal(session.canUpload(), false, 'Hochladen bleibt gesperrt');
  assert.equal(JSON.parse(storage.getItem(slotKey('account:7'))).owner, 'lokal-ungesichert', 'lokaler Stand unverändert');
  assert.equal(listLocalSaves(storage).some(e => e.kind === 'backup'), false);
  // Platz wieder frei: der nächste Abgleich sichert und übernimmt
  storage.setItem = realSet;
  const again = await session.reconcile(() => { applied++; return true; });
  assert.equal(again.outcome, 'ready');
  assert.equal(applied, 1);
  assert.equal(listLocalSaves(storage).some(e => e.kind === 'backup'), true);
});

// ── 401 nur für das eigene Token ──
test('401 auf eine Anfrage mit altem Token löscht das neue Token eines anderen Tabs nicht', async () => {
  globalThis.localStorage = createMemoryStorage();
  const api = Object.create(AstraforgeAPI);
  api.token = 'tok-alt';
  localStorage.setItem('astraforge_token', 'tok-alt');
  globalThis.fetch = async () => {
    // Während die Anfrage läuft, meldet sich ein anderer Tab neu an
    localStorage.setItem('astraforge_token', 'tok-neu');
    localStorage.setItem('astraforge_username', 'bert');
    return new Response(JSON.stringify({ error: 'Sitzung ungültig.' }), { status: 401, headers: { 'content-type': 'application/json' } });
  };
  await assert.rejects(api._request('/game/status'), (e) => e.status === 401);
  assert.equal(localStorage.getItem('astraforge_token'), 'tok-neu', 'fremdes neues Token bleibt');
  assert.equal(localStorage.getItem('astraforge_username'), 'bert');
  assert.equal(api.isLoggedIn(), false, 'dieser Seitenaufruf vergisst nur sein altes Token');

  // Gleiches Token: wie bisher lokal abmelden
  api.token = 'tok-neu';
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'x' }), { status: 401, headers: { 'content-type': 'application/json' } });
  await assert.rejects(api._request('/game/status'));
  assert.equal(localStorage.getItem('astraforge_token'), null);
  // contribute() nutzt dieselbe Regel
  api.token = 'tok-c';
  localStorage.setItem('astraforge_token', 'tok-andere');
  await api.contribute({});
  assert.equal(localStorage.getItem('astraforge_token'), 'tok-andere');
});
