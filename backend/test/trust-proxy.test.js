// CT-N4: Hinter dem Reverse-Proxy gelten IP-Limits pro Client, nicht global für alle.
const { startApp } = require('./helpers'); // setzt TRUST_PROXY=1
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTrustProxy } = require('../lib/proxy');

test('parseTrustProxy: Standard immer aus (auch Produktion), Hop-Zahl, Liste, Unsinn abgelehnt', () => {
  // Fix-Welle 2, Fund 5: ohne ausdrückliche Konfiguration wird X-Forwarded-For nie vertraut
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy(''), false);
  assert.equal(parseTrustProxy('   '), false);
  assert.equal(parseTrustProxy('false'), false);
  assert.equal(parseTrustProxy('0'), false);
  assert.equal(parseTrustProxy('1'), 1);
  assert.equal(parseTrustProxy('2'), 2);
  assert.deepEqual(parseTrustProxy('loopback, 10.0.0.0/8'), ['loopback', '10.0.0.0/8']);
  assert.deepEqual(parseTrustProxy('172.16.0.5,fd00::/8'), ['172.16.0.5', 'fd00::/8']);
  assert.throws(() => parseTrustProxy('true'), /unsicher/);
  assert.throws(() => parseTrustProxy('99'), /höchstens/);
  assert.throws(() => parseTrustProxy('yes please'), /ungültige Einträge/);
  assert.throws(() => parseTrustProxy('10.0.0.0/8, *'), /ungültige Einträge: \*/);
});

test('createApp in Produktion ohne TRUST_PROXY vertraut keinem Proxy', () => {
  const { createApp } = require('../app');
  const app = createApp({ NODE_ENV: 'production' });
  assert.equal(app.get('trust proxy'), false);
  const fn = app.get('trust proxy fn');
  assert.equal(fn('10.0.0.1', 0), false, 'X-Forwarded-For würde ausgewertet');
});

let ctx;
test.before(async () => { ctx = await startApp(); });
test.after(() => ctx.close());

const login = (ip, username = 'nobody', password = 'wrong-password') =>
  ctx.api('POST', '/api/auth/login', { body: { username, password }, headers: { 'X-Forwarded-For': ip } });

test('11 Fehlversuche von Client A sperren Client B nicht', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await login('203.0.113.10', `u${i}`)).status, 401);
  assert.equal((await login('203.0.113.10', 'u10')).status, 429, 'Client A muss gesperrt sein');
  const b = await login('203.0.113.20', 'someone');
  assert.equal(b.status, 401, `Client B darf nicht gesperrt sein (Status ${b.status})`);
});

test('Limit je Benutzername greift auch bei wechselnden IPs', async () => {
  const statuses = [];
  for (let i = 0; i < 21; i++) statuses.push((await login(`192.0.2.${i + 1}`, 'victim')).status);
  assert.deepEqual(statuses.slice(0, 20), Array(20).fill(401));
  assert.equal(statuses[20], 429);
});

test('req.ip ist die Client-IP aus X-Forwarded-For (1 Hop)', async () => {
  // Gleiche trust-proxy-Einstellung wie die App, eigene Mini-App mit Prüfroute
  const express = require('express');
  const probe = express();
  probe.set('trust proxy', ctx.app.get('trust proxy'));
  probe.get('/ip', (req, res) => res.json({ ip: req.ip }));
  const server = await new Promise((r) => { const s = probe.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/ip`, { headers: { 'X-Forwarded-For': '1.2.3.4, 203.0.113.7' } });
    assert.equal((await res.json()).ip, '203.0.113.7');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
