// Fix-Welle 2, Fund 6: Eine Chat-Sperre (403) darf den Spieler nicht abmelden. Nur 401 beendet die lokale Sitzung.
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { AstraforgeAPI } = await import('../src/lib/api-client.js');

function respond(status, body) {
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function loginLocally() {
  AstraforgeAPI.token = 'tok';
  AstraforgeAPI.username = 'spieler';
  localStorage.setItem('astraforge_token', 'tok');
  localStorage.setItem('astraforge_username', 'spieler');
}

const quiet = console.error;
test.before(() => { console.error = () => {}; });
test.after(() => { console.error = quiet; });

test('403 (z. B. Chat-Sperre) wirft den Fehler, meldet aber nicht ab', async () => {
  loginLocally();
  respond(403, { error: 'Du bist im Chat gesperrt.' });
  await assert.rejects(AstraforgeAPI._request('/chat/send', 'POST', { message: 'hi' }), (err) => err.status === 403 && /gesperrt/.test(err.message));
  assert.equal(AstraforgeAPI.token, 'tok');
  assert.equal(localStorage.getItem('astraforge_token'), 'tok');
  assert.equal(AstraforgeAPI.isLoggedIn(), true);
});

test('401 (Sitzung ungültig/widerrufen) meldet lokal ab', async () => {
  loginLocally();
  respond(401, { error: 'Sitzung ungültig oder abgelaufen.' });
  await assert.rejects(AstraforgeAPI._request('/game/status'), (err) => err.status === 401);
  assert.equal(AstraforgeAPI.token, null);
  assert.equal(localStorage.getItem('astraforge_token'), null);
});

test('Logout entfernt nur das eigene Token (anderer Tab hat sich inzwischen neu angemeldet)', () => {
  loginLocally();
  localStorage.setItem('astraforge_token', 'tok-anderer-tab');
  AstraforgeAPI.logout();
  assert.equal(AstraforgeAPI.token, null, 'dieser Seitenaufruf ist abgemeldet');
  assert.equal(localStorage.getItem('astraforge_token'), 'tok-anderer-tab', 'fremde Anmeldung bleibt');
  localStorage.setItem('astraforge_token', 'tok');
  AstraforgeAPI.token = 'tok';
  AstraforgeAPI.logout();
  assert.equal(localStorage.getItem('astraforge_token'), null, 'eigenes Token wird entfernt');
});

test('saveGame sendet baseRevision; Fehlerantworten tragen ihre Daten (409 mit Cloud-Stand)', async () => {
  loginLocally();
  let sent = null;
  globalThis.fetch = async (url, config) => {
    sent = JSON.parse(config.body);
    return new Response(JSON.stringify({ error: 'Konflikt', code: 'revision-conflict', revision: 4, gameData: { a: 1 } }), { status: 409, headers: { 'content-type': 'application/json' } });
  };
  await assert.rejects(AstraforgeAPI.saveGame({ stats: {} }, 3), (err) => err.status === 409 && err.data.revision === 4 && err.data.gameData.a === 1);
  assert.equal(sent.baseRevision, 3);
  assert.equal(AstraforgeAPI.token, 'tok', '409 meldet nicht ab');
});

test('revokeSession ruft POST /auth/logout mit dem Token auf', async () => {
  loginLocally();
  const calls = [];
  globalThis.fetch = async (url, config) => {
    calls.push({ url, method: config.method, auth: config.headers.Authorization });
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  assert.equal(await AstraforgeAPI.revokeSession(), true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/auth\/logout$/);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].auth, 'Bearer tok');
});

// Fix-Welle 3, Fund 6: /game/load ohne isAdmin hat die Admin-Ansicht abgeschaltet. Das Konto-Format ist jetzt überall
// gleich; der Client setzt fehlende Felder trotzdem nicht mehr auf false.
test('loadGame übernimmt isAdmin und Konto-ID aus dem einheitlichen Konto-Format', async () => {
  loginLocally();
  AstraforgeAPI.isAdmin = false;
  respond(200, { gameData: null, account: { id: 5, username: 'spieler', flagged: false, flagReason: '', isAdmin: true } });
  await AstraforgeAPI.loadGame();
  assert.equal(AstraforgeAPI.isAdmin, true);
  assert.equal(AstraforgeAPI.currentUserId(), '5');
  // ältere Antwort ohne isAdmin: Wert bleibt stehen statt auf false zu fallen
  respond(200, { gameData: null, account: { username: 'spieler', flagged: false, flagReason: '' } });
  await AstraforgeAPI.loadGame();
  assert.equal(AstraforgeAPI.isAdmin, true);
});

test('Konto-ID: aus Login, sonst aus dem eigenen Token; Kontowechsel und Logout räumen sie weg', async () => {
  respond(200, { token: 'tokA', userId: 11, username: 'anna', account: { id: 11, username: 'anna', flagged: false, flagReason: '', isAdmin: false } });
  await AstraforgeAPI.login('anna', 'pw');
  assert.equal(AstraforgeAPI.currentUserId(), '11');
  respond(200, { token: 'tokB', userId: 12, username: 'bert', account: { id: 12, username: 'bert', flagged: false, flagReason: '', isAdmin: false } });
  await AstraforgeAPI.login('bert', 'pw');
  assert.equal(AstraforgeAPI.currentUserId(), '12');
  AstraforgeAPI.logout();
  assert.equal(AstraforgeAPI.currentUserId(), null);
  assert.equal(localStorage.getItem('astraforge_user_id'), null);
  // Sitzung von vor diesem Update (keine ID gespeichert): ID aus der Token-Nutzlast
  const payload = Buffer.from(JSON.stringify({ id: 42, tv: 0 })).toString('base64url');
  AstraforgeAPI.token = `h.${payload}.s`;
  assert.equal(AstraforgeAPI.currentUserId(), '42');
  AstraforgeAPI.token = null;
});
