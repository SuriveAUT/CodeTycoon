// Logout/Login mit lokaler Sicherung (Fix-Welle 2 Fund 2, Fix-Welle 3 Funde 1–4, Test-Paket 9).
// Integration: echter Store (saveState, forceCloudSync, Sync-Sperre, snapshotState), echter API-Client mit
// gestubbtem Server, localStorage-Stub. Nur die Browser-Seiteneffekte (Dialog, Reload) kommen als Abhängigkeiten.
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { setState, saveState, forceCloudSync, snapshotState, lockCloudSync, isCloudSyncLocked, SAVE_KEY } = await import('../src/store/gameState.js');
const { AstraforgeAPI } = await import('../src/lib/api-client.js');
const {
  logoutWithCloudSync, resolveAccountBackup, readAccountBackup, writeAccountBackup, removeAccountBackup, accountBackupKey,
} = await import('../src/lib/logoutFlow.js');

const A = { id: '7', name: 'anna', clicks: 4242 };
const B = { id: '8', name: 'bert', clicks: 11 };

// Server-Stub: zeichnet jeden Cloud-Save auf; failSave = Ablehnung (Cooldown, Validierung, Netz)
const server = { uploads: [], failSave: null };
AstraforgeAPI.saveGame = async (data) => {
  if (server.failSave) throw new Error(server.failSave);
  server.uploads.push({ user: AstraforgeAPI.userId, clicks: data?.stats?.manualClicks });
  return { ok: true };
};

// Zeit vorstellen, damit die 30-s-Drossel von saveState nie der Grund ist, warum nichts hochgeladen wird
const realNow = Date.now;
let offset = 0;
Date.now = () => realNow() + offset;
const later = () => { offset += 31_000; };

function signIn(user) {
  AstraforgeAPI.token = `tok-${user.id}`;
  AstraforgeAPI.userId = user.id;
  AstraforgeAPI.username = user.name;
}
function play(clicks) { setState('stats', 'manualClicks', clicks); }

// Ein Logout mit den Browser-Seiteneffekten als Protokoll
function logoutDeps(user, { choice = 'keep' } = {}) {
  const calls = [];
  const deps = {
    userId: user.id,
    username: user.name,
    syncCloud: () => forceCloudSync(),
    askOnSyncFailure: async (err) => { calls.push(`ask:${err.message}`); return choice; },
    snapshot: () => snapshotState(),
    offerExport: async (err, save) => { calls.push({ export: err.message, clicks: save?.stats?.manualClicks }); },
    revokeSession: async () => { calls.push('revoke'); },
    logoutLocal: () => { calls.push('logoutLocal'); AstraforgeAPI.logout(); },
    wipeLocalSaveAndReload: () => { calls.push('reload'); localStorage.removeItem(SAVE_KEY); play(0); /* frischer Gast nach Reload */ },
  };
  return { deps, calls };
}

// Login-Auflösung wie in App.jsx resolveBackupFor
function loginDeps(user, ask, cloudClicks) {
  const calls = [];
  return {
    calls,
    deps: {
      userId: user.id,
      lockSync: lockCloudSync,
      ask: async (entry) => { calls.push('ask'); return ask(entry); },
      applyLocal: (save) => { calls.push('applyLocal'); play(save.stats.manualClicks); },
      uploadLocal: () => { calls.push('upload'); return forceCloudSync({ bypassLock: true }); },
      applyCloud: () => { calls.push('applyCloud'); play(cloudClicks); },
    },
  };
}

test.beforeEach(() => {
  server.uploads.length = 0;
  server.failSave = null;
  removeAccountBackup(A.id);
  removeAccountBackup(B.id);
  AstraforgeAPI.logout();
  later();
});
test.after(() => { Date.now = realNow; });

test('Cloud-Save abgelehnt + "lokal behalten": Sicherung unter der Konto-ID, gemeinsamer Stand geleert, abgemeldet', async () => {
  signIn(A);
  play(A.clicks);
  assert.equal(saveState(), true);
  server.failSave = 'Zu schnell gespeichert. Bitte warte kurz.';
  const { deps, calls } = logoutDeps(A);
  const r = await logoutWithCloudSync(deps);
  assert.equal(r.outcome, 'logged-out-kept-local');
  assert.deepEqual(calls, ['ask:Zu schnell gespeichert. Bitte warte kurz.', 'revoke', 'logoutLocal', 'reload']);
  assert.equal(readAccountBackup(A.id).save.stats.manualClicks, A.clicks);
  assert.equal(readAccountBackup(A.id).username, A.name);
  assert.equal(readAccountBackup(B.id), null);
  assert.equal(localStorage.getItem(SAVE_KEY), null, 'der gemeinsame Stand gehört keinem Konto mehr');
  assert.equal(AstraforgeAPI.isLoggedIn(), false);
});

test('Kontowechsel: Konto B überschreibt die Sicherung von A nicht und lädt A nie hoch; A bekommt sie zurück', async () => {
  // A scheitert beim Logout
  signIn(A);
  play(A.clicks);
  server.failSave = 'offline';
  assert.equal((await logoutWithCloudSync(logoutDeps(A).deps)).outcome, 'logged-out-kept-local');
  const backupA = localStorage.getItem(accountBackupKey(A.id));
  server.failSave = null;

  // B meldet sich an: keine Frage, Cloud-Stand von B, danach Autosave
  signIn(B);
  const b = loginDeps(B, () => 'local', B.clicks);
  assert.equal((await resolveAccountBackup(b.deps)).outcome, 'no-backup');
  assert.deepEqual(b.calls, ['applyCloud']);
  later(); saveState();
  await forceCloudSync();
  assert.ok(server.uploads.length >= 1);
  assert.ok(server.uploads.every(u => u.user === B.id && u.clicks === B.clicks), JSON.stringify(server.uploads));
  assert.equal(localStorage.getItem(accountBackupKey(A.id)), backupA, 'Sicherung von A unverändert');

  // B scheitert ebenfalls: eigene Sicherung, die von A bleibt
  server.failSave = 'offline';
  assert.equal((await logoutWithCloudSync(logoutDeps(B).deps)).outcome, 'logged-out-kept-local');
  assert.equal(localStorage.getItem(accountBackupKey(A.id)), backupA);
  assert.equal(readAccountBackup(B.id).save.stats.manualClicks, B.clicks);
  server.failSave = null;
  server.uploads.length = 0;

  // A meldet sich wieder an und wählt ausdrücklich „lokal“: genau A's Stand landet in A's Cloud
  signIn(A);
  const a = loginDeps(A, () => 'local', 1);
  assert.equal((await resolveAccountBackup(a.deps)).outcome, 'uploaded-local');
  assert.deepEqual(a.calls, ['ask', 'applyLocal', 'upload']);
  assert.deepEqual(server.uploads, [{ user: A.id, clicks: A.clicks }]);
  assert.equal(readAccountBackup(A.id), null, 'Sicherung nach erfolgreichem Upload entfernt');
  assert.equal(readAccountBackup(B.id).save.stats.manualClicks, B.clicks, 'Sicherung von B bleibt');
});

test('Abbruch (Esc/Overlay = cancel, oder kein Ergebnis): nichts hochladen, Sicherung bleibt', async () => {
  signIn(A);
  writeAccountBackup(A.id, A.name, { stats: { manualClicks: A.clicks } });
  for (const choice of ['cancel', undefined, 'irgendwas']) {
    const l = loginDeps(A, () => choice, 99);
    later();
    assert.equal((await resolveAccountBackup(l.deps)).outcome, 'deferred', String(choice));
    assert.deepEqual(l.calls, ['ask', 'applyCloud']);
    assert.equal(readAccountBackup(A.id).save.stats.manualClicks, A.clicks);
  }
  assert.ok(server.uploads.every(u => u.clicks !== A.clicks), 'Sicherung wurde nicht hochgeladen');
  assert.equal(isCloudSyncLocked(), false, 'Sperre nach der Entscheidung wieder frei');
});

test('"Cloud-Stand laden" verwirft die Sicherung, ohne sie hochzuladen', async () => {
  signIn(A);
  writeAccountBackup(A.id, A.name, { stats: { manualClicks: A.clicks } });
  const l = loginDeps(A, () => 'cloud', 5);
  assert.equal((await resolveAccountBackup(l.deps)).outcome, 'cloud');
  assert.deepEqual(l.calls, ['ask', 'applyCloud']);
  assert.equal(readAccountBackup(A.id), null);
  assert.deepEqual(server.uploads, []);
});

test('Upload der gewählten Sicherung scheitert: Sicherung bleibt liegen', async () => {
  signIn(A);
  writeAccountBackup(A.id, A.name, { stats: { manualClicks: A.clicks } });
  server.failSave = 'Validierung fehlgeschlagen';
  const r = await resolveAccountBackup(loginDeps(A, () => 'local', 1).deps);
  assert.equal(r.outcome, 'upload-failed');
  assert.match(r.error.message, /Validierung/);
  assert.equal(readAccountBackup(A.id).save.stats.manualClicks, A.clicks);
});

test('Paralleler Autosave während der Konfliktfrage lädt nichts hoch; danach läuft der Sync wieder', async () => {
  signIn(A);
  writeAccountBackup(A.id, A.name, { stats: { manualClicks: A.clicks } });
  play(3); // Stand, den ein Autosave jetzt in die Cloud schreiben würde
  let answer;
  const l = loginDeps(A, () => new Promise((resolve) => { answer = resolve; }), 3);
  const pending = resolveAccountBackup(l.deps);
  await new Promise((r) => setImmediate(r));
  assert.equal(isCloudSyncLocked(), true);
  for (let i = 0; i < 3; i++) { later(); assert.equal(saveState(), true, 'lokal wird weiter gespeichert'); }
  await assert.rejects(forceCloudSync(), /gesperrt/, 'Tab-Wechsel-Sync ist ebenfalls gesperrt');
  assert.deepEqual(server.uploads, [], 'kein Upload während der Entscheidung');

  answer('local');
  assert.equal((await pending).outcome, 'uploaded-local');
  assert.deepEqual(server.uploads, [{ user: A.id, clicks: A.clicks }], 'nur der ausdrücklich gewählte Upload');
  assert.equal(isCloudSyncLocked(), false);
  later(); saveState();
  assert.equal(server.uploads.length, 2, 'Autosave nach der Entscheidung wieder aktiv');
});

test('Speicher voll beim Logout: kein Abmelden, kein Reload, Export wird angeboten', async () => {
  signIn(A);
  play(A.clicks);
  server.failSave = 'offline';
  const realSet = localStorage.setItem;
  localStorage.setItem = (k, v) => {
    if (String(k).startsWith('codetycoon_account_backup:') || k === SAVE_KEY) {
      const e = new Error('QuotaExceededError: Der Speicher ist voll.'); e.name = 'QuotaExceededError'; throw e;
    }
    return realSet(k, v);
  };
  try {
    assert.equal(saveState(), false, 'saveState meldet den Schreibfehler');
    const { deps, calls } = logoutDeps(A);
    const r = await logoutWithCloudSync(deps);
    assert.equal(r.outcome, 'backup-failed');
    assert.deepEqual(calls, ['ask:offline', { export: 'QuotaExceededError: Der Speicher ist voll.', clicks: A.clicks }]);
    assert.equal(AstraforgeAPI.isLoggedIn(), true, 'angemeldet geblieben');
    assert.equal(readAccountBackup(A.id), null);
  } finally {
    localStorage.setItem = realSet;
  }
});

test('Gesperrter Speicher bzw. unbekannte Konto-ID: ebenfalls kein Reload, sondern Export', async () => {
  signIn(A);
  play(A.clicks);
  server.failSave = 'offline';
  const { deps, calls } = logoutDeps({ id: null, name: A.name });
  assert.equal((await logoutWithCloudSync(deps)).outcome, 'backup-failed');
  assert.ok(!calls.includes('reload') && !calls.includes('logoutLocal'));
  const realGet = localStorage.getItem;
  localStorage.getItem = () => null; // Schreiben „klappt“, lässt sich aber nicht bestätigen
  try {
    const second = logoutDeps(A);
    assert.equal((await logoutWithCloudSync(second.deps)).outcome, 'backup-failed');
    assert.ok(!second.calls.includes('reload'));
  } finally {
    localStorage.getItem = realGet;
  }
});

test('Cloud-Save abgelehnt + Abbruch: angemeldet bleiben, nichts sichern oder löschen', async () => {
  signIn(A);
  play(A.clicks);
  saveState();
  server.failSave = 'offline';
  const { deps, calls } = logoutDeps(A, { choice: 'cancel' });
  assert.equal((await logoutWithCloudSync(deps)).outcome, 'cancelled');
  assert.deepEqual(calls, ['ask:offline']);
  assert.equal(readAccountBackup(A.id), null);
  assert.ok(localStorage.getItem(SAVE_KEY));
  assert.equal(AstraforgeAPI.isLoggedIn(), true);
});

test('Cloud-Save angenommen: Token widerrufen, abmelden, lokalen Stand entfernen; Widerruf-Fehler blockiert nicht', async () => {
  signIn(A);
  const { deps, calls } = logoutDeps(A);
  deps.revokeSession = async () => { calls.push('revoke'); throw new Error('offline'); };
  assert.equal((await logoutWithCloudSync(deps)).outcome, 'logged-out');
  assert.deepEqual(calls, ['revoke', 'logoutLocal', 'reload']);
  assert.equal(readAccountBackup(A.id), null);
});

test('App.jsx: Login sperrt den Sync vor dem Token, Upload nur über die ausdrückliche Wahl', () => {
  const src = readFileSync(new URL('../src/components/App.jsx', import.meta.url), 'utf8');
  const login = src.slice(src.indexOf("case 'auth-login':"), src.indexOf("case 'auth-logout':"));
  assert.ok(login.indexOf('lockCloudSync()') > -1 && login.indexOf('lockCloudSync()') < login.indexOf('AstraforgeAPI.login('), 'Sperre vor dem Login');
  assert.match(login, /resolveBackupFor\(/);
  assert.doesNotMatch(src, /choice !== 'cloud'/);
  assert.doesNotMatch(src, /reloadKeepingLocalSave/);
  const logout = src.slice(src.indexOf("case 'auth-logout':"), src.indexOf("case 'force-sync':"));
  assert.match(logout, /logoutWithCloudSync\(/);
  assert.match(logout, /userId: AstraforgeAPI\.currentUserId\(\)/);
  assert.match(logout, /offerExport:/);
  assert.match(src, /uploadLocal: \(\) => forceCloudSync\(\{ bypassLock: true \}\)/);
});
