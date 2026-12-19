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
