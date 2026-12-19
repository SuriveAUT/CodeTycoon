// Fix-Welle 4, Vereinfachung A: lokale Spielstände pro Identität statt Löschen und Hochladen.
//
// Integration: echter API-Client (eigene Instanz pro simuliertem Seitenaufruf) gegen einen Fake-Server über
// globalThis.fetch, echte Speicher-Sitzung (lib/saveSession.js), echte Slots/Migration (lib/saveSlots.js) und echte
// Abläufe (lib/logoutFlow.js). Ein „Seitenaufruf“ ist genau das, was App.jsx nach Login/Logout per Reload bekommt:
// neue API-Instanz aus dem localStorage, neue Sitzung, Stand aus dem Schlüssel der Identität.
import { createMemoryStorage } from './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { AstraforgeAPI } = await import('../src/lib/api-client.js');
const { createSaveSession } = await import('../src/lib/saveSession.js');
const {
  slotKey, listLocalSaves, readEntrySave, removeEntry, canAdoptEntry, writeAccountBackup, migrateLegacySaves,
  LEGACY_SAVE_KEY, BACKUP_PREFIX, MIGRATION_FLAG, GUEST_SLOT,
} = await import('../src/lib/saveSlots.js');
const { logoutFlow, adoptLocalSave } = await import('../src/lib/logoutFlow.js');

const quiet = console.error;
test.before(() => { console.error = () => {}; });
test.after(() => { console.error = quiet; });

// ── Fake-Server ──
const USERS = { anna: { id: 7, pw: 'a' }, bert: { id: 8, pw: 'b' } };
let server;
function resetServer() {
  server = { saves: {}, revs: {}, uploads: [], tokens: new Map(), failLoad: false, loadNull: false, saveStatus: 0, offline: false, accountIdOverride: null };
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, config = {}) => {
  if (server.offline) throw new TypeError('fetch failed');
  const path = new URL(url).pathname.replace(/^\/api/, '');
  const auth = (config.headers?.Authorization || '').replace(/^Bearer /, '');
  const userId = server.tokens.get(auth);
  const body = config.body ? JSON.parse(config.body) : null;
  const account = (id) => ({ id: server.accountIdOverride ?? id, username: Object.keys(USERS).find(n => USERS[n].id === id), flagged: false, flagReason: '', isAdmin: false });
  if (path === '/auth/login') {
    const u = USERS[body.username];
    if (!u || u.pw !== body.password) return json(401, { error: 'Ungültige Anmeldedaten.' });
    const token = `tok-${u.id}-${server.tokens.size}`;
    server.tokens.set(token, u.id);
    return json(200, { token, userId: u.id, username: body.username, account: account(u.id) });
  }
  if (!userId) return json(401, { error: 'Sitzung ungültig.' });
  if (path === '/auth/logout') { for (const [t, id] of server.tokens) if (id === userId) server.tokens.delete(t); return json(200, { ok: true }); }
  if (path === '/game/load') {
    if (server.failLoad) return json(503, { error: 'Datenbank nicht erreichbar.' });
    const save = server.loadNull ? null : server.saves[userId] ?? null;
    return json(200, { gameData: save, revision: server.revs[userId] ?? 0, account: account(userId) });
  }
  if (path === '/game/save') {
    if (server.saveStatus === 401) { server.tokens.delete(auth); return json(401, { error: 'Sitzung abgelaufen.' }); }
    if (server.saveStatus) return json(server.saveStatus, { error: 'Save abgelehnt.' });
    // Compare-and-Swap wie backend/routes/game.js (Fix-Welle 6)
    const rev = server.revs[userId] ?? 0;
    if (body.baseRevision !== rev) return json(409, { error: 'Konflikt', code: 'revision-conflict', revision: rev, gameData: server.saves[userId] ?? null });
    server.saves[userId] = body.gameData;
    server.revs[userId] = rev + 1;
    server.uploads.push({ userId, owner: body.gameData.owner, clicks: body.gameData.stats.manualClicks });
    return json(200, { ok: true, revision: rev + 1, account: account(userId) });
  }
  return json(404, { error: 'unbekannt' });
};

// ── Gerät und Seitenaufrufe ──
let clock = 1_000_000;
const now = () => clock;
function tick(ms = 31_000) { clock += ms; }
function device() {
  resetServer();
  globalThis.localStorage = createMemoryStorage();
  return globalThis.localStorage;
}
const freshSave = (owner) => ({ owner, stats: { lastSave: 0, manualClicks: 0 } });
const clone = (v) => JSON.parse(JSON.stringify(v));

// Wie App.jsx: Stand aus dem Schlüssel der Identität, Speichern = saveState, Abgleich = reconcileCloud
function openPage() {
  const api = Object.create(AstraforgeAPI);
  api.token = localStorage.getItem('astraforge_token');
  api.username = localStorage.getItem('astraforge_username');
  api.userId = localStorage.getItem('astraforge_user_id');
  const session = createSaveSession({ api, storage: localStorage, now, isActive: () => true, wait: async () => {} });
  let state = session.readLocal() ?? freshSave(session.userId ? `fresh-${session.userId}` : 'guest');
  const page = {
    api, session,
    get state() { return state; },
    play(owner, clicks) { state = { ...state, owner, stats: { ...state.stats, manualClicks: clicks } }; },
    save() {
      state = { ...state, stats: { ...state.stats, lastSave: now() } };
      const ok = session.writeLocal(clone(state));
      session.maybeUpload(clone(state), () => {});
      return ok;
    },
    apply(save, { force } = {}) {
      if (!force && !(Number(save?.stats?.lastSave) > Number(state.stats.lastSave))) return false;
      state = clone(save);
      return true;
    },
    async start(opts) {
      if (!session.userId) return { outcome: 'guest' };
      const r = await session.reconcile((s, o) => page.apply(s, o), opts);
      if (r.applied) page.save();
      return r;
    },
    // Seite verstecken (visibilitychange): speichern und, falls freigegeben, hochladen
    async hide() {
      page.save();
      if (session.canUpload()) await session.upload(clone(state)).catch(() => {});
    },
  };
  return page;
}
async function flush() { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); }

// Login wie App.jsx: Stand der aktuellen Identität sichern, anmelden, neu laden, Cloud abgleichen
async function login(page, name) {
  assert.equal(page.save(), true);
  await page.api.login(name, USERS[name].pw);
  // Zwischen Login und Reload kann noch ein visibilitychange/beforeunload speichern
  await page.hide();
  const next = openPage();
  await next.start();
  return next;
}
async function logout(page, { askChoice = 'logout', beforeReload } = {}) {
  let reloaded = false;
  const asked = [];
  const r = await logoutFlow({
    saveLocal: () => page.save(),
    snapshot: () => clone(page.state),
    upload: () => page.session.upload(clone(page.state)),
    askOnSyncFailure: async (err) => { asked.push(err.message); return askChoice; },
    offerExport: async () => { asked.push('export'); },
    revokeSession: () => page.api.revokeSession(),
    logoutLocal: () => page.api.logout(),
    reload: () => { reloaded = true; },
  });
  if (!reloaded) return { r, asked, page };
  if (beforeReload) await beforeReload(page);
  await page.hide();   // visibilitychange beim Wechsel: schreibt nur in den eigenen Schlüssel
  const next = openPage();
  await next.start();
  return { r, asked, page: next };
}

test('Kontowechsel A → B → A: jeder Stand bleibt bei seiner Identität, Uploads nur mit eigenem Stand', async () => {
  device();
  server.saves[7] = { owner: 'anna', stats: { lastSave: 10, manualClicks: 100 } };
  server.saves[8] = { owner: 'bert', stats: { lastSave: 10, manualClicks: 20 } };
  let page = openPage();
  assert.equal(page.session.slot, GUEST_SLOT);
  page.play('guest', 5);

  page = await login(page, 'anna');
  assert.equal(page.session.slot, 'account:7');
  assert.equal(page.state.owner, 'anna', 'Login lädt den Cloud-Stand von A');
  assert.equal(page.session.canUpload(), true);
  page.play('anna', 150);
  tick();
  page.save();
  await flush();

  ({ page } = await logout(page));
  assert.equal(page.session.slot, GUEST_SLOT);
  assert.equal(page.state.owner, 'guest');
  assert.equal(page.state.stats.manualClicks, 5, 'Gaststand nach Logout unverändert');

  page = await login(page, 'bert');
  assert.equal(page.state.owner, 'bert');
  page.play('bert', 25);
  tick();
  page.save();
  await flush();
  ({ page } = await logout(page));

  page = await login(page, 'anna');
  assert.equal(page.state.owner, 'anna');
  assert.equal(page.state.stats.manualClicks, 150, 'A bekommt genau ihren Stand zurück');

  for (const u of server.uploads) {
    assert.equal(u.owner, u.userId === 7 ? 'anna' : 'bert', `Konto ${u.userId} hat nur eigenen Fortschritt hochgeladen`);
  }
  assert.equal(server.saves[8].stats.manualClicks, 25);
  assert.ok(listLocalSaves().every(e => e.kind === 'slot'), 'keine Löschungen, keine Sicherungen nötig');
  assert.deepEqual(listLocalSaves().map(e => e.slot).sort(), ['account:7', 'account:8', 'guest']);
});

test('Gast → Login ohne Übernahme: Gastfortschritt bleibt unter guest und wird nie hochgeladen', async () => {
  device();
  server.saves[7] = { owner: 'anna', stats: { lastSave: 10, manualClicks: 100 } };
  let page = openPage();
  page.play('guest', 999);
  page = await login(page, 'anna');
  tick();
  page.save();
  await page.hide();
  await flush();
  assert.equal(page.state.owner, 'anna');
  assert.ok(server.uploads.length > 0);
  assert.ok(server.uploads.every(u => u.owner === 'anna'), 'nur der Kontostand wurde hochgeladen');
  assert.equal(readEntrySave(slotKey(GUEST_SLOT)).stats.manualClicks, 999, 'Gaststand liegt unverändert unter guest');
  const guest = listLocalSaves().find(e => e.slot === GUEST_SLOT);
  assert.equal(canAdoptEntry(guest, page.session.slot), true, 'angeboten wird nur die ausdrückliche Übernahme');
});

function adoptDeps(page, entry, { confirm = true } = {}) {
  return {
    entry,
    confirm: async () => confirm,
    readSave: readEntrySave,
    prepare: (raw) => ({ ...clone(raw), stats: { ...raw.stats, lastSave: now() } }),
    backupCurrent: () => Boolean(writeAccountBackup(page.session.userId, 'anna', clone(page.state), localStorage, now())),
    upload: (save) => page.session.upload(save),
    applyLocal: (save) => page.apply(save, { force: true }) && page.save(),
    removeSource: (key) => removeEntry(key),
  };
}

test('Gast → Login mit Übernahme: nur nach Bestätigung hochladen, alter Kontostand wird gesichert', async () => {
  device();
  server.saves[7] = { owner: 'anna', stats: { lastSave: 10, manualClicks: 100 } };
  let page = openPage();
  page.play('guest', 42);
  page = await login(page, 'anna');
  const guest = listLocalSaves().find(e => e.slot === GUEST_SLOT);

  const declined = await adoptLocalSave(adoptDeps(page, guest, { confirm: false }));
  assert.equal(declined.outcome, 'cancelled');
  assert.ok(server.uploads.every(u => u.owner !== 'guest'), 'ohne Bestätigung kein Upload');
  assert.ok(readEntrySave(guest.key));

  const r = await adoptLocalSave(adoptDeps(page, guest));
  assert.equal(r.outcome, 'adopted');
  assert.equal(server.saves[7].owner, 'guest', 'Gastfortschritt liegt jetzt im Konto');
  assert.equal(server.saves[7].stats.manualClicks, 42);
  assert.equal(page.state.stats.manualClicks, 42);
  assert.equal(readEntrySave(guest.key), null, 'Gaststand wurde ins Konto verschoben');
  const backup = listLocalSaves().find(e => e.kind === 'backup');
  assert.equal(readEntrySave(backup.key).stats.manualClicks, 100, 'bisheriger Kontostand liegt als Sicherung bereit');
});

test('Übernahme mit fehlgeschlagenem Upload ändert nichts', async () => {
  device();
  server.saves[7] = { owner: 'anna', stats: { lastSave: 10, manualClicks: 100 } };
  let page = openPage();
  page.play('guest', 42);
  page = await login(page, 'anna');
  const guest = listLocalSaves().find(e => e.slot === GUEST_SLOT);
  server.saveStatus = 500;
  const r = await adoptLocalSave(adoptDeps(page, guest));
  assert.equal(r.outcome, 'upload-failed');
  assert.equal(page.state.owner, 'anna');
  assert.equal(readEntrySave(guest.key).stats.manualClicks, 42, 'Gaststand bleibt');
  assert.equal(server.saves[7].owner, 'anna');
});

test('Fehlgeschlagener Load: Upload bleibt gesperrt, lokal wird im Kontoschlüssel gespeichert; später gewinnt die Cloud', async () => {
  device();
  server.saves[7] = { owner: 'anna', stats: { lastSave: 10, manualClicks: 500 } };
  let page = openPage();
  page.play('guest', 3);
  server.failLoad = true;
  page = await login(page, 'anna');
  assert.equal(page.session.canUpload(), false, 'kein Entsperren nach fehlgeschlagenem Load');
  assert.equal(page.state.owner, 'fresh-7');
  page.play('fresh-7', 9);
  tick();
  assert.equal(page.save(), true, 'lokales Speichern im Kontoschlüssel geht weiter');
  await page.hide();
  await flush();
  assert.equal(server.uploads.length, 0, 'nichts hochgeladen');
  await assert.rejects(page.session.upload(page.state), (e) => e.code === 'not-loaded');
  assert.equal(readEntrySave(slotKey('account:7')).stats.manualClicks, 9);
  assert.equal(readEntrySave(slotKey(GUEST_SLOT)).stats.manualClicks, 3, 'Gaststand unberührt');

  // Nächster Versuch (Intervall/Rückkehr in den Tab) klappt: der nie abgeglichene lokale Stand verliert, wird gesichert
  server.failLoad = false;
  const r = await page.start();
  assert.equal(r.outcome, 'ready');
  assert.equal(page.state.stats.manualClicks, 500, 'Cloud-Stand gewinnt');
  assert.equal(page.session.canUpload(), true);
  const backup = listLocalSaves().find(e => e.kind === 'backup' && e.userId === '7');
  assert.equal(readEntrySave(backup.key).stats.manualClicks, 9, 'lokaler Stand als Sicherung erhalten');
});

test('Konto-ID der Load-Antwort passt nicht zum Token: Upload bleibt gesperrt', async () => {
  device();
  let page = openPage();
  page = await login(page, 'anna');
  server.accountIdOverride = 8;
  const again = openPage();
  const r = await again.start();
  assert.equal(r.outcome, 'account-mismatch');
  assert.equal(again.session.canUpload(), false);
});

test('401 während des Uploads: Sitzung endet, Stand bleibt im Kontoschlüssel, Gast wird nicht berührt', async () => {
  device();
  server.saves[7] = { owner: 'anna', stats: { lastSave: 10, manualClicks: 100 } };
  let page = openPage();
  page.play('guest', 1);
  page = await login(page, 'anna');
  page.play('anna', 120);
  server.saveStatus = 401;
  await assert.rejects(page.session.upload(clone(page.state)), (e) => e.status === 401);
  assert.equal(page.api.isLoggedIn(), false, '401 meldet lokal ab');
  assert.equal(page.session.sessionEnded(), true);
  assert.equal(page.session.canUpload(), false);
  await assert.rejects(page.session.upload(clone(page.state)), (e) => e.code === 'no-token', 'ohne Token kein „Erfolg“');
  tick();
  page.save();   // Autosave läuft weiter – in den Kontoschlüssel, nicht in den Gastschlüssel
  await page.hide();
  assert.equal(readEntrySave(slotKey('account:7')).stats.manualClicks, 120);
  assert.equal(readEntrySave(slotKey(GUEST_SLOT)).stats.manualClicks, 1);
  const reloaded = openPage();
  assert.equal(reloaded.session.slot, GUEST_SLOT, 'nach Reload Gast');
  assert.equal(reloaded.state.stats.manualClicks, 1);
});

test('visibilitychange beim Wechsel speichert nie in die falsche Identität und stellt nichts Gelöschtes wieder her', async () => {
  device();
  server.saves[7] = { owner: 'anna', stats: { lastSave: 10, manualClicks: 100 } };
  let page = openPage();
  page.play('guest', 7);
  // Login: zwischen Token und Reload versteckt sich der Tab
  page = await login(page, 'anna');
  assert.equal(readEntrySave(slotKey(GUEST_SLOT)).owner, 'guest');
  // Logout: nach dem Abmelden, vor dem Reload speichert visibilitychange noch einmal
  page.play('anna', 130);
  const { page: guestPage } = await logout(page, {
    beforeReload: async (p) => { tick(); p.save(); await p.hide(); },
  });
  assert.equal(readEntrySave(slotKey('account:7')).stats.manualClicks, 130, 'Kontostand im Kontoschlüssel');
  assert.equal(readEntrySave(slotKey(GUEST_SLOT)).stats.manualClicks, 7, 'Gaststand nicht überschrieben');
  assert.ok(server.uploads.every(u => u.owner === 'anna'));
  // Alles löschen: Speichern angehalten, ein späteres visibilitychange schreibt den gelöschten Stand nicht neu
  guestPage.session.suspend();
  removeEntry(slotKey(GUEST_SLOT));
  assert.equal(guestPage.save(), false);
  await guestPage.hide();
  assert.equal(readEntrySave(slotKey(GUEST_SLOT)), null);
});

test('Logout löscht nie: Upload scheitert → fragen; „angemeldet bleiben“ bricht ab, „abmelden“ behält den Stand', async () => {
  device();
  server.saves[7] = { owner: 'anna', stats: { lastSave: 10, manualClicks: 100 } };
  let page = openPage();
  page = await login(page, 'anna');
  page.play('anna', 140);
  server.saveStatus = 500;
  const stay = await logout(page, { askChoice: 'cancel' });
  assert.equal(stay.r.outcome, 'cancelled');
  assert.equal(page.api.isLoggedIn(), true);

  const out = await logout(page, { askChoice: 'logout' });
  assert.equal(out.r.outcome, 'logged-out-local-only');
  assert.equal(readEntrySave(slotKey('account:7')).stats.manualClicks, 140, 'Stand bleibt unter dem Konto');
  // Nächster Login: lokaler Stand ist neuer und wird nach erfolgreichem Load hochgeladen
  server.saveStatus = 0;
  tick();
  page = await login(out.page, 'anna');
  assert.equal(page.state.stats.manualClicks, 140);
  tick();
  page.save();
  await flush();
  assert.equal(server.saves[7].stats.manualClicks, 140);
});

test('Logout ohne lokales Speichern: nicht abmelden, Export anbieten', async () => {
  device();
  let page = openPage();
  page = await login(page, 'anna');
  const realSet = localStorage.setItem;
  localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  try {
    const { r, asked } = await logout(page);
    assert.equal(r.outcome, 'save-failed');
    assert.deepEqual(asked, ['export']);
    assert.equal(page.api.isLoggedIn(), true);
  } finally {
    localStorage.setItem = realSet;
  }
});

test('„Cloud laden“ mit gameData: null übernimmt nichts und löscht keine Sicherung', async () => {
  device();
  writeAccountBackup('7', 'anna', { owner: 'anna-alt', stats: { lastSave: 5, manualClicks: 77 } }, localStorage, 1);
  let page = openPage();
  page = await login(page, 'anna');
  page.play('anna', 11);
  server.loadNull = true;
  const r = await page.session.reconcile((s, o) => page.apply(s, o), { force: true });
  assert.equal(r.applied, false);
  assert.equal(r.cloudEmpty, true);
  assert.equal(page.state.stats.manualClicks, 11);
  assert.ok(listLocalSaves().some(e => e.kind === 'backup' && e.userId === '7'), 'Sicherung bleibt');
});

test('Migration: alter gemeinsamer Stand wird zum Gast-Stand, Konto-Sicherungen bleiben', async () => {
  device();
  localStorage.setItem(LEGACY_SAVE_KEY, JSON.stringify({ owner: 'legacy', stats: { lastSave: 50, manualClicks: 60 } }));
  localStorage.setItem(`${BACKUP_PREFIX}7`, JSON.stringify({ userId: '7', username: 'anna', at: 1, save: { owner: 'anna-backup', stats: { lastSave: 40, manualClicks: 70 } } }));
  localStorage.setItem(`${BACKUP_PREFIX}8`, JSON.stringify({ userId: '8', username: 'bert', at: 1, save: { owner: 'bert-backup', stats: { lastSave: 40, manualClicks: 80 } } }));
  localStorage.setItem('codetycoon_unsynced_backup', 'anna');

  const page = openPage();   // als Gast: gemeinsamer Stand wird der Gast-Stand
  assert.equal(page.state.owner, 'legacy');
  assert.equal(localStorage.getItem(LEGACY_SAVE_KEY), null, 'nach bestätigter Kopie in den Gastschlüssel kein Doppel');
  assert.equal(localStorage.getItem(MIGRATION_FLAG), '1');
  assert.equal(localStorage.getItem('codetycoon_unsynced_backup'), null, 'reine Markierung ohne Stand wird aufgeräumt');
  assert.deepEqual(migrateLegacySaves({ storage: localStorage }), { migrated: false }, 'nur einmal');

  const kinds = listLocalSaves().map(e => `${e.kind}:${e.slot || e.userId || ''}`).sort();
  assert.deepEqual(kinds, ['backup:7', 'backup:8', 'slot:guest']);
  const anna = await login(page, 'anna');
  const entries = listLocalSaves();
  const byKey = (k) => entries.find(e => e.key === k);
  assert.equal(canAdoptEntry(byKey(`${BACKUP_PREFIX}7`), anna.session.slot), true, 'eigene Sicherung übernehmbar');
  assert.equal(canAdoptEntry(byKey(`${BACKUP_PREFIX}8`), anna.session.slot), false, 'fremde Sicherung nie');
  assert.equal(canAdoptEntry(byKey(slotKey('account:7')), anna.session.slot), false, 'eigener aktiver Stand nicht');
  assert.equal(canAdoptEntry(byKey(slotKey(GUEST_SLOT)), 'guest'), false, 'als Gast keine Übernahme');
});

// Fix-Welle 5, B1: Der alte gemeinsame Stand kommt nie automatisch in ein Konto – auch nicht bei leerer Cloud, wo
// er vorher als „lokaler Kontostand“ ungefragt hochgeladen wurde.
test('Migration angemeldet, Cloud leer: alter Stand wird Gast-Stand, nie Konto, nie hochgeladen', async () => {
  device();
  localStorage.setItem(LEGACY_SAVE_KEY, JSON.stringify({ owner: 'legacy', stats: { lastSave: 900, manualClicks: 60 } }));
  const api = Object.create(AstraforgeAPI);
  await api.login('anna', 'a');   // altes Client-Login (vor dem Update), Cloud-Stand leer
  const page = openPage();
  assert.equal(page.session.slot, 'account:7');
  assert.notEqual(page.state.owner, 'legacy', 'Kontostand startet nicht mit dem alten Stand');
  assert.equal(readEntrySave(slotKey(GUEST_SLOT)).owner, 'legacy', 'alter Stand liegt beim Gast');
  const r = await page.start();
  assert.equal(r.outcome, 'ready');
  tick(); page.save(); await page.hide(); await flush();
  tick(); page.save(); await flush();
  assert.ok(server.uploads.length > 0, 'Konto lädt seinen eigenen Stand hoch');
  assert.ok(server.uploads.every(u => u.owner !== 'legacy'), 'nichts aus der Migration hochgeladen');
  assert.equal(readEntrySave(slotKey('account:7')).owner, 'fresh-7');
});

test('Migration bei belegtem Gastschlüssel: „Alter lokaler Stand“ bleibt Importquelle, nur per Klick + Bestätigung', async () => {
  device();
  localStorage.setItem(slotKey(GUEST_SLOT), JSON.stringify({ owner: 'guest', stats: { lastSave: 5, manualClicks: 3 } }));
  localStorage.setItem(LEGACY_SAVE_KEY, JSON.stringify({ owner: 'legacy', stats: { lastSave: 900, manualClicks: 60 } }));
  server.saves[7] = { owner: 'anna', stats: { lastSave: 10, manualClicks: 100 } };
  const api = Object.create(AstraforgeAPI);
  await api.login('anna', 'a');
  let page = openPage();
  await page.start();
  assert.equal(page.state.owner, 'anna');
  assert.equal(readEntrySave(slotKey(GUEST_SLOT)).owner, 'guest', 'Gaststand nicht überschrieben');
  const legacy = listLocalSaves().find(e => e.kind === 'legacy');
  assert.ok(legacy, 'alter Stand bleibt als eigene Importquelle');
  assert.equal(canAdoptEntry(legacy, page.session.slot), true);
  tick(); page.save(); await flush();
  assert.ok(server.uploads.every(u => u.owner !== 'legacy'), 'ohne Klick nichts hochgeladen');
  const declined = await adoptLocalSave({
    entry: legacy, confirm: async () => false, readSave: readEntrySave, prepare: clone,
    backupCurrent: () => true, upload: (s) => page.session.upload(s), applyLocal: () => true, removeSource: removeEntry,
  });
  assert.equal(declined.outcome, 'cancelled');
  assert.ok(server.uploads.every(u => u.owner !== 'legacy'), 'ohne Bestätigung nichts hochgeladen');
});

test('Gast lädt nie hoch, auch nicht ausdrücklich', async () => {
  device();
  const page = openPage();
  await assert.rejects(page.session.upload(page.state), (e) => e.code === 'guest');
  assert.equal(page.session.maybeUpload(page.state), false);
});
