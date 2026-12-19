// Fix-Welle 2, Fund 8: Migrationsfehler dürfen nicht verschluckt werden. Nur "duplicate column name" ist erwartet;
// sonst startet der Server nicht (Exit 1, kein listen). Das Schema wird vor dem Start geprüft.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const sqlite3 = require('sqlite3');

const SERVER = path.join(__dirname, '..', 'server.js');

function makeOldDb(file) {
  return new Promise((resolve, reject) => {
    const conn = new sqlite3.Database(file, (err) => {
      if (err) return reject(err);
      conn.run(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL, game_save TEXT, prestige_score INTEGER DEFAULT 0, total_scrap REAL DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`, (e) => conn.close(() => (e ? reject(e) : resolve())));
    });
  });
}

function runServer(env, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER], { cwd, env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 8000);
    child.on('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal, out, err }); });
  });
}

test('Server bricht bei einem Migrationsfehler ab und lauscht nicht (schreibgeschützte Alt-DB)', { skip: process.getuid && process.getuid() === 0 ? 'als root greift chmod nicht' : false }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codetycoon-mig-'));
  t.after(() => { fs.chmodSync(dir, 0o700); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'old.sqlite');
  await makeOldDb(file);
  fs.chmodSync(file, 0o444);
  fs.chmodSync(dir, 0o555); // auch kein Journal anlegbar
  const res = await runServer({ NODE_ENV: 'test', DB_PATH: file, PORT: '0', JWT_SECRET: crypto.randomBytes(32).toString('hex') }, dir);
  assert.equal(res.signal, null, `Server lief weiter statt abzubrechen:\n${res.out}\n${res.err}`);
  assert.equal(res.code, 1);
  assert.match(res.err, /DB-Migration fehlgeschlagen/);
  assert.doesNotMatch(res.out, /live on port/);
});

test('verifySchema meldet fehlende Spalten, isDuplicateColumn erkennt nur den erwarteten Fehler', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codetycoon-mig-'));
  process.env.DB_PATH = path.join(dir, 'fresh.sqlite');
  const db = require('../db');
  try {
    await db.ready; // frische DB: alle Spalten vorhanden
    await db.verifySchema(db);
    await assert.rejects(db.verifySchema(db, { users: ['id', 'is_admin', 'gibt_es_nicht'] }), /users\.gibt_es_nicht/);
    assert.equal(db.isDuplicateColumn(new Error('SQLITE_ERROR: duplicate column name: flagged')), true);
    assert.equal(db.isDuplicateColumn(new Error('SQLITE_READONLY: attempt to write a readonly database')), false);
    assert.equal(db.isDuplicateColumn(new Error('SQLITE_FULL: database or disk is full')), false);
  } finally {
    await new Promise((r) => db.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── Test-Paket 9 (Fix-Welle 3): Upgrade einer befüllten Alt-DB und erneuter Start ───────────────────────────────
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = require('net').createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
    srv.on('error', reject);
  });
}

// Startet den Server und wartet auf "live on port"; liefert { stop } oder wirft mit der Ausgabe
function startServer(env, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], { cwd, env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Server nicht gestartet:\n${out}\n${err}`)); }, 10000);
    const stop = () => new Promise((r) => { if (child.exitCode !== null) return r(); child.once('exit', () => r()); child.kill('SIGTERM'); });
    child.stdout.on('data', (d) => { out += d; if (/live on port/.test(out)) { clearTimeout(timer); resolve({ stop }); } });
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Server beendet (${code}):\n${out}\n${err}`)); });
  });
}

const dbAll = (file, sql) => new Promise((resolve, reject) => {
  const conn = new sqlite3.Database(file, (e) => {
    if (e) return reject(e);
    conn.all(sql, [], (err, rows) => conn.close(() => (err ? reject(err) : resolve(rows))));
  });
});

test('Befüllte Alt-DB: Migration ergänzt Spalten, behält Daten und Logins; zweiter Start ist idempotent', async (t) => {
  const bcrypt = require('bcryptjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codetycoon-mig-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'old.sqlite');
  await makeOldDb(file);
  const save = { version: 9, stats: { lastSave: 1, manualClicks: 77 }, resources: { scrap: 123 } };
  const hash = await bcrypt.hash('correct-horse-battery', 4);
  await new Promise((resolve, reject) => {
    const conn = new sqlite3.Database(file, (e) => {
      if (e) return reject(e);
      conn.serialize(() => {
        conn.run('INSERT INTO users (username, password_hash, game_save, prestige_score, total_scrap) VALUES (?, ?, ?, ?, ?)',
          ['altspieler', hash, JSON.stringify(save), 5, 1234.5]);
        conn.run('INSERT INTO users (username, password_hash, prestige_score) VALUES (?, ?, ?)', ['ohnesave', hash, 0],
          (err) => conn.close(() => (err ? reject(err) : resolve())));
      });
    });
  });

  const env = { NODE_ENV: 'test', DB_PATH: file, JWT_SECRET: crypto.randomBytes(32).toString('hex') };
  for (const round of [1, 2]) {
    const port = await freePort();
    const server = await startServer({ ...env, PORT: String(port) }, dir);
    try {
      const cols = (await dbAll(file, 'PRAGMA table_info(users)')).map((c) => c.name);
      for (const c of ['server_last_save_at', 'flagged', 'flag_reason', 'xp_earned', 'save_version', 'token_version', 'chat_banned', 'is_admin', 'save_revision']) {
        assert.ok(cols.includes(c), `Start ${round}: Spalte ${c} fehlt`);
      }
      const rows = await dbAll(file, 'SELECT username, game_save, prestige_score, total_scrap, flagged, is_admin, token_version FROM users ORDER BY id');
      assert.equal(rows.length, 2, `Start ${round}: Datensätze`);
      assert.deepEqual(JSON.parse(rows[0].game_save), save, `Start ${round}: Spielstand unverändert`);
      assert.equal(rows[0].prestige_score, 5);
      assert.equal(rows[0].total_scrap, 1234.5);
      assert.deepEqual(rows.map((r) => [r.flagged, r.is_admin, r.token_version]), [[0, 0, 0], [0, 0, 0]], 'Standardwerte für Altkonten');
      // Fix-Welle 6: vorhandener Spielstand bekommt Revision 1, Konto ohne Spielstand bleibt bei 0 (auch beim 2. Start)
      const revs = await dbAll(file, 'SELECT save_revision FROM users ORDER BY id');
      assert.deepEqual(revs.map((r) => r.save_revision), [1, 0], `Start ${round}: Revisionen`);

      const base = `http://127.0.0.1:${port}/api`;
      const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'altspieler', password: 'correct-horse-battery' }) });
      assert.equal(login.status, 200, `Start ${round}: Login eines Altkontos`);
      const { token, account } = await login.json();
      assert.equal(account.isAdmin, false);
      const load = await fetch(`${base}/game/load`, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(load.status, 200);
      const loaded = await load.json();
      assert.deepEqual(loaded.gameData, save);
      assert.equal(loaded.revision, 1);
    } finally {
      await server.stop();
    }
  }
});
