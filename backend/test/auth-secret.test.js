// CT-N2: kein öffentlich bekannter Ersatzschlüssel, Fail-Closed beim Start, zufälliger Schlüssel nur in Entwicklung.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const fs = require('fs');
const jwt = require('jsonwebtoken');

const { resolveJwtSecret, MIN_SECRET_LENGTH } = require('../lib/auth');
const BACKEND = path.join(__dirname, '..');
const OLD_DEFAULT = 'very_secret_key_change_in_production';

test('ohne JWT_SECRET in Produktion: Fehler statt Ersatzschlüssel', () => {
  assert.throws(() => resolveJwtSecret({ NODE_ENV: 'production' }), /JWT_SECRET fehlt/);
});

test('ohne JWT_SECRET und ohne NODE_ENV: ebenfalls Fehler (nur development/test bekommen einen Zufallsschlüssel)', () => {
  assert.throws(() => resolveJwtSecret({}), /JWT_SECRET fehlt/);
});

test('zu kurzer Schlüssel wird abgewiesen', () => {
  const good = require('crypto').randomBytes(16).toString('hex'); // 32 Hex-Zeichen
  assert.throws(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: good.slice(0, MIN_SECRET_LENGTH - 1) }), /zu kurz/);
  assert.equal(resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: good }).source, 'env');
});

test('triviale oder mit Leerraum gesetzte Schlüssel werden abgewiesen (Fix-Welle 2, Fund 11)', () => {
  const good = require('crypto').randomBytes(32).toString('base64');
  const weak = {
    'nur Leerzeichen': ' '.repeat(40),
    'Zeilenumbruch am Ende': `${good}\n`,
    'Leerzeichen vorn': ` ${good}`,
    'ein Zeichen': 'x'.repeat(MIN_SECRET_LENGTH),
    'wenige Zeichen': 'abababababcdcdcdcdcdabababababcdcdcd',
    'Muster': '0123456789'.repeat(4),
    'Muster lang': 'abcdefghijklmnop'.repeat(3),
  };
  for (const [label, JWT_SECRET] of Object.entries(weak)) {
    assert.throws(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET }), /Leerraum|zu einfach|zu kurz/, label);
  }
  assert.equal(resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: good }).source, 'env');
  // lange Passphrase mit Leerzeichen innen bleibt erlaubt
  assert.equal(resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'Kaffee Tastatur Mondlicht Brücke 2026 Zebra' }).source, 'env');
  assert.equal(resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: require('crypto').randomBytes(32).toString('hex') }).source, 'env');
});

test('bekannte Platzhalter werden nie akzeptiert, auch nicht in Entwicklung', () => {
  for (const NODE_ENV of ['production', 'development']) {
    assert.throws(() => resolveJwtSecret({ NODE_ENV, JWT_SECRET: OLD_DEFAULT }), /Platzhalter/);
    assert.throws(() => resolveJwtSecret({ NODE_ENV, JWT_SECRET: 'change_me' }), /Platzhalter/);
  }
});

test('Entwicklung: zufälliger Schlüssel pro Prozess, nie der alte Default', () => {
  const a = resolveJwtSecret({ NODE_ENV: 'development' });
  const b = resolveJwtSecret({ NODE_ENV: 'development' });
  assert.equal(a.source, 'random');
  assert.notEqual(a.secret, b.secret);
  assert.notEqual(a.secret, OLD_DEFAULT);
  assert.ok(a.secret.length >= MIN_SECRET_LENGTH);
});

test('der alte Default-Schlüssel steht nirgends mehr im Backend-Code', () => {
  const hits = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      if (name === 'node_modules' || name === 'test') continue;
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.js') && fs.readFileSync(p, 'utf8').includes(OLD_DEFAULT) && !p.endsWith(path.join('lib', 'auth.js'))) hits.push(p);
    }
  };
  walk(BACKEND);
  assert.deepEqual(hits, []);
});

test('server.js bricht ohne JWT_SECRET in Produktion beim Start ab (Exit-Code 1)', () => {
  const env = { ...process.env, NODE_ENV: 'production', PORT: '0', DB_PATH: path.join(require('os').tmpdir(), `ct-nosecret-${process.pid}.sqlite`) };
  delete env.JWT_SECRET;
  // cwd ohne .env, damit dotenv nichts nachlädt
  const r = spawnSync(process.execPath, [path.join(BACKEND, 'server.js')], { env, cwd: require('os').tmpdir(), encoding: 'utf8', timeout: 15000 });
  assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, /JWT_SECRET fehlt/);
  try { fs.rmSync(env.DB_PATH, { force: true }); } catch { /* egal */ }
});

test('mit dem alten Default signierte Tokens werden abgewiesen (Admin-Fälschung)', async () => {
  const { startApp } = require('./helpers');
  const ctx = await startApp();
  try {
    const forged = jwt.sign({ id: 1, username: 'TestAdmin' }, OLD_DEFAULT);
    const r = await ctx.api('GET', '/api/game/admin/flagged', { token: forged });
    assert.equal(r.status, 401);
    const chat = await ctx.api('POST', '/api/chat/send', { token: forged, body: { message: 'hi' } });
    assert.equal(chat.status, 401);
    const trade = await ctx.api('POST', '/api/stocks/trade', { token: forged, body: { stockId: 'stk_scrap', shares: 1, direction: 'buy' } });
    assert.equal(trade.status, 401);
    // alg=none wird ebenfalls abgewiesen
    const none = jwt.sign({ id: 1, username: 'TestAdmin' }, null, { algorithm: 'none' });
    assert.equal((await ctx.api('GET', '/api/game/status', { token: none })).status, 401);
  } finally {
    await ctx.close();
  }
});
