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
