// Fix-Welle 2, Fund 2: Logout darf den lokalen Spielstand nicht löschen, wenn der Cloud-Save abgelehnt wurde.
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { logoutWithCloudSync, hasPendingLocalBackup, clearLocalBackupPending } = await import('../src/lib/logoutFlow.js');

function harness({ syncFails = false, choice = 'keep' } = {}) {
  const calls = [];
  const deps = {
    username: 'spieler',
    syncCloud: async () => { calls.push('sync'); if (syncFails) throw new Error('Zu schnell gespeichert. Bitte warte kurz.'); },
    askOnSyncFailure: async (err) => { calls.push(`ask:${err.message}`); return choice; },
    revokeSession: async () => { calls.push('revoke'); },
    logoutLocal: () => calls.push('logoutLocal'),
    wipeLocalSaveAndReload: () => calls.push('wipe'),
    keepLocalSaveAndReload: () => calls.push('keep'),
  };
  return { deps, calls };
}

test.beforeEach(() => clearLocalBackupPending());

test('Cloud-Save abgelehnt + "lokal behalten": abmelden, Token widerrufen, lokalen Stand NICHT löschen', async () => {
  const { deps, calls } = harness({ syncFails: true, choice: 'keep' });
  const r = await logoutWithCloudSync(deps);
  assert.equal(r.outcome, 'logged-out-kept-local');
  assert.ok(!calls.includes('wipe'), `lokaler Stand gelöscht: ${calls}`);
  assert.deepEqual(calls, ['sync', 'ask:Zu schnell gespeichert. Bitte warte kurz.', 'revoke', 'logoutLocal', 'keep']);
  assert.equal(hasPendingLocalBackup('spieler'), true);
  assert.equal(hasPendingLocalBackup('jemand_anders'), false, 'Markierung gilt nur für denselben Account');
});

test('Cloud-Save abgelehnt + Abbruch: angemeldet bleiben, nichts löschen', async () => {
  const { deps, calls } = harness({ syncFails: true, choice: 'cancel' });
  const r = await logoutWithCloudSync(deps);
  assert.equal(r.outcome, 'cancelled');
  assert.deepEqual(calls, ['sync', 'ask:Zu schnell gespeichert. Bitte warte kurz.']);
  assert.equal(hasPendingLocalBackup('spieler'), false);
});

test('Cloud-Save angenommen: Token widerrufen, abmelden, lokalen Stand entfernen', async () => {
  const { deps, calls } = harness();
  const r = await logoutWithCloudSync(deps);
  assert.equal(r.outcome, 'logged-out');
  assert.deepEqual(calls, ['sync', 'revoke', 'logoutLocal', 'wipe']);
});

test('Ein fehlgeschlagener Token-Widerruf blockiert das Abmelden nicht', async () => {
  const { deps, calls } = harness();
  deps.revokeSession = async () => { calls.push('revoke'); throw new Error('offline'); };
  assert.equal((await logoutWithCloudSync(deps)).outcome, 'logged-out');
  assert.deepEqual(calls, ['sync', 'revoke', 'logoutLocal', 'wipe']);
});

test('App.jsx nutzt den Ablauf und löscht beim Logout nicht mehr bedingungslos', () => {
  const src = readFileSync(new URL('../src/components/App.jsx', import.meta.url), 'utf8');
  const start = src.indexOf("case 'auth-logout':");
  const block = src.slice(start, src.indexOf('return;', start));
  assert.match(block, /logoutWithCloudSync\(/);
  assert.doesNotMatch(block, /\.finally\([^)]*reloadWithoutLocalSave/);
});
