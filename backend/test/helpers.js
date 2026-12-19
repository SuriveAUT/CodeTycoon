// Gemeinsame Test-Hilfen: eigene Wegwerf-DB, Test-Umgebung, App auf einem freien Port.
// Muss VOR allen App-Modulen geladen werden (Module lesen Umgebungsvariablen beim require).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codetycoon-test-'));
process.env.NODE_ENV = 'test';
process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
process.env.JWT_SECRET = process.env.TEST_JWT_SECRET || crypto.randomBytes(32).toString('hex');
process.env.ADMIN_USERNAME = 'TestAdmin';
process.env.TRUST_PROXY = process.env.TRUST_PROXY ?? '1';

async function startApp() {
  const db = require('../db');
  await db.ready;
  const { createApp } = require('../app');
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function api(method, url, { body, token, headers = {} } = {}) {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json = null;
    const text = await res.text();
    try { json = JSON.parse(text); } catch { /* kein JSON */ }
    return { status: res.status, headers: res.headers, json, text };
  }

  // Legt einen Account an und loggt ein; jede IP (X-Forwarded-For) bekommt eigene Rate-Limits
  let ipCounter = 1;
  async function createUser(username, password = 'correct-horse-battery') {
    const ip = `198.51.100.${ipCounter++}`;
    const headers = { 'X-Forwarded-For': ip };
    const reg = await api('POST', '/api/auth/register', { body: { username, password }, headers });
    if (reg.status !== 201) throw new Error(`register ${username}: ${reg.status} ${reg.text}`);
    const login = await api('POST', '/api/auth/login', { body: { username, password }, headers });
    if (login.status !== 200) throw new Error(`login ${username}: ${login.status} ${login.text}`);
    return { token: login.json.token, id: login.json.userId, username };
  }

  // Admin nur per Provisionierung (scripts/provision-admin.js), nie über den Namen bei der Registrierung
  async function createAdmin(username = 'BossAccount', password = 'correct-horse-battery') {
    const user = await createUser(username, password);
    const { provisionAdmin } = require('../scripts/provision-admin');
    await provisionAdmin(db, { id: user.id });
    const headers = { 'X-Forwarded-For': `198.51.100.${ipCounter++}` };
    const login = await api('POST', '/api/auth/login', { body: { username, password }, headers });
    if (login.status !== 200) throw new Error(`login admin ${username}: ${login.status} ${login.text}`);
    return { token: login.json.token, id: login.json.userId, username, account: login.json.account };
  }

  async function close() {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => db.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return { app, server, base, api, createUser, createAdmin, close, db };
}

module.exports = { startApp, tmpDir };
