#!/usr/bin/env node
// Admin-Provisionierung (Fix-Welle 2, Fund 3). Setzt oder entzieht users.is_admin für ein bestehendes Konto –
// gebunden an die Konto-ID, nicht an den Namen. Nur auf dem Server ausführen (braucht Zugriff auf die DB-Datei).
//
//   node backend/scripts/provision-admin.js --list
//   node backend/scripts/provision-admin.js --id 42            # Konto 42 wird Admin
//   node backend/scripts/provision-admin.js --username Chef    # Name wird einmalig zur ID aufgelöst
//   node backend/scripts/provision-admin.js --id 42 --revoke   # Admin-Recht entziehen
//
// Jede Änderung erhöht token_version: alte Tokens des Kontos werden ungültig, der neue Login bekommt die
// passende Laufzeit (Admin 12 h). DB_PATH wie beim Server (Standard backend/database.sqlite).
require('dotenv').config();

function parseArgs(argv) {
  const out = { list: false, revoke: false, id: null, username: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--list') out.list = true;
    else if (arg === '--revoke') out.revoke = true;
    else if (arg === '--id') out.id = argv[++i];
    else if (arg === '--username') out.username = argv[++i];
    else throw new Error(`Unbekanntes Argument: ${arg}`);
  }
  return out;
}

const get = (db, sql, params) => new Promise((resolve, reject) => db.get(sql, params, (e, r) => (e ? reject(e) : resolve(r))));
const all = (db, sql, params) => new Promise((resolve, reject) => db.all(sql, params, (e, r) => (e ? reject(e) : resolve(r))));
const run = (db, sql, params) => new Promise((resolve, reject) => db.run(sql, params, function (e) { return e ? reject(e) : resolve(this.changes); }));

// Kern für CLI und Tests: liefert { id, username, isAdmin }
async function provisionAdmin(db, { id, username, revoke = false }) {
  const { parseUserId } = require('../lib/admin');
  let row;
  if (id !== null && id !== undefined) {
    const parsed = parseUserId(id);
    if (parsed === null) throw new Error(`Ungültige Konto-ID: ${id}`);
    row = await get(db, 'SELECT id, username FROM users WHERE id = ?', [parsed]);
  } else if (username) {
    row = await get(db, 'SELECT id, username FROM users WHERE username = ?', [String(username)]);
  } else {
    throw new Error('--id oder --username angeben.');
  }
  if (!row) throw new Error('Konto nicht gefunden.');
  await run(db, 'UPDATE users SET is_admin = ?, token_version = COALESCE(token_version, 0) + 1 WHERE id = ?', [revoke ? 0 : 1, row.id]);
  return { id: row.id, username: row.username, isAdmin: !revoke };
}

async function listAdmins(db) {
  return all(db, 'SELECT id, username FROM users WHERE is_admin = 1 ORDER BY id', []);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const db = require('../db');
  try {
    await db.ready;
    if (args.list) {
      const admins = await listAdmins(db);
      console.log(admins.length ? admins.map((a) => `${a.id}\t${a.username}`).join('\n') : '(keine Admins in der DB)');
      if (process.env.ADMIN_USER_ID) console.log(`ADMIN_USER_ID aus der Umgebung: ${process.env.ADMIN_USER_ID}`);
      return;
    }
    const result = await provisionAdmin(db, args);
    console.log(`${result.isAdmin ? 'Admin gesetzt' : 'Admin entzogen'}: ID ${result.id} (${result.username}). Bestehende Sitzungen des Kontos sind beendet.`);
  } finally {
    await new Promise((resolve) => db.close(() => resolve()));
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Fehler: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { provisionAdmin, listAdmins, parseArgs };
