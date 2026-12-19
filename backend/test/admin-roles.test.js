// Fix-Welle 2, Fund 3 (Admin an Konto-ID statt Name), Fund 6 (401 vs. 403), Fund 7 (Token-Widerruf bei Logout/Bann)
const { startApp } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

let ctx;
let ip = 1;
const nextIp = () => ({ 'X-Forwarded-For': `192.0.2.${ip++}` });
test.before(async () => { ctx = await startApp(); });
test.after(() => ctx.close());

const register = (username, password = 'correct-horse-battery') =>
  ctx.api('POST', '/api/auth/register', { body: { username, password }, headers: nextIp() });
const login = (username, password = 'correct-horse-battery') =>
  ctx.api('POST', '/api/auth/login', { body: { username, password }, headers: nextIp() });
const send = (token, message) => ctx.api('POST', '/api/chat/send', { token, body: { message }, headers: nextIp() });
const dbRun = (sql, params) => new Promise((res, rej) => ctx.db.run(sql, params, (e) => (e ? rej(e) : res())));

// ── Fund 3 ─────────────────────────────────────────────────────────────────
test('ADMIN_USERNAME (und Varianten) ist bei der Registrierung reserviert', async () => {
  assert.equal(process.env.ADMIN_USERNAME, 'TestAdmin');
  for (const name of ['TestAdmin', 'testadmin', 'TESTADMIN', 'T3stAdm1n']) {
    const r = await register(name);
    assert.equal(r.status, 400, `${name}: ${r.text}`);
    assert.match(r.json.error, /reserviert/);
  }
});

test('MODERATOR_USERNAMES sind bei der Registrierung reserviert', async () => {
  process.env.MODERATOR_USERNAMES = 'ChatWache, Aufsicht';
  try {
    assert.equal((await register('chatwache')).status, 400);
    assert.equal((await register('Aufsicht')).status, 400);
  } finally {
    delete process.env.MODERATOR_USERNAMES;
  }
});

test('Ein Konto mit dem Admin-Namen (z. B. vor der Konfiguration angelegt) hat keine Admin-Rechte', async () => {
  // direkt in die DB, weil die Registrierung den Namen inzwischen ablehnt
  const bcrypt = require('bcryptjs');
  await dbRun('INSERT INTO users (username, password_hash) VALUES (?, ?)', ['TestAdmin', await bcrypt.hash('correct-horse-battery', 4)]);
  const l = await login('TestAdmin');
  assert.equal(l.status, 200);
  assert.equal(l.json.account.isAdmin, false);
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: l.json.token })).status, 403);
  assert.equal((await ctx.api('GET', '/api/game/status', { token: l.json.token })).json.isAdmin, false);
  assert.equal((await send(l.json.token, '/users')).status, 403);
});

test('Admin nur per Provisionierung (DB-Flag an der ID); Admin-Token lebt höchstens 12 h', async () => {
  const admin = await ctx.createAdmin('Chefin');
  assert.equal(admin.account.isAdmin, true);
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: admin.token })).status, 200);
  const { exp, iat } = jwt.decode(admin.token);
  assert.ok(exp - iat <= 12 * 3600, `Admin-Token gilt ${exp - iat}s`);
  const normal = await ctx.createUser('normalo');
  const n = jwt.decode(normal.token);
  assert.equal(n.exp - n.iat, 7 * 24 * 3600);
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: normal.token })).status, 403);
});

test('ADMIN_USER_ID macht genau dieses Konto zum Admin – aber erst nach neuer Anmeldung mit 12-h-Token', async () => {
  const u = await ctx.createUser('envchef');
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: u.token })).status, 403);
  process.env.ADMIN_USER_ID = String(u.id);
  try {
    // Fix-Welle 3, Fund 5: die bestehende 7-Tage-Sitzung wird nicht still zum Admin, sondern ungültig
    assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: u.token })).status, 401);
    assert.equal((await ctx.api('GET', '/api/game/status', { token: u.token })).status, 401);
    const l = await login('envchef');
    assert.equal(l.status, 200);
    assert.equal(l.json.account.isAdmin, true);
    const { exp, iat } = jwt.decode(l.json.token);
    assert.ok(exp - iat <= 12 * 3600, `Admin-Token gilt ${exp - iat}s`);
    assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: l.json.token })).status, 200);
    // und zurück: Rolle entzogen -> Admin-Token ungültig
    delete process.env.ADMIN_USER_ID;
    assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: l.json.token })).status, 401);
  } finally {
    delete process.env.ADMIN_USER_ID;
  }
});

test('is_admin direkt in der DB gesetzt: alte Nicht-Admin-Sitzung wird ungültig statt Admin', async () => {
  const u = await ctx.createUser('dbchef');
  await dbRun('UPDATE users SET is_admin = 1 WHERE id = ?', [u.id]);
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: u.token })).status, 401);
  const l = await login('dbchef');
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: l.json.token })).status, 200);
});

// ── Fix-Welle 3, Fund 6 ────────────────────────────────────────────────────
test('Login, Save, Load und Status liefern dasselbe Konto-Format (inkl. isAdmin und id)', async () => {
  const { ACCOUNT_FIELDS } = require('../lib/account');
  const admin = await ctx.createAdmin('FormatChefin');
  const user = await ctx.createUser('formatnormalo');
  for (const [who, isAdmin] of [[admin, true], [user, false]]) {
    const l = await login(who.username);
    const token = l.json.token;
    const gameData = structuredClone(require('./fixtures/client-saves.json').early);
    gameData.stats.lastSave = Date.now();
    const save = await ctx.api('POST', '/api/game/save', { token, body: { baseRevision: 0, gameData } });
    assert.equal(save.status, 200, save.text);
    const load = await ctx.api('GET', '/api/game/load', { token });
    const status = await ctx.api('GET', '/api/game/status', { token });
    assert.equal(load.status, 200, load.text);
    const views = { login: l.json.account, save: save.json.account, load: load.json.account, status: status.json };
    for (const [where, acc] of Object.entries(views)) {
      assert.deepEqual(Object.keys(acc).sort(), [...ACCOUNT_FIELDS].sort(), `${who.username}/${where}: ${JSON.stringify(acc)}`);
      assert.equal(acc.isAdmin, isAdmin, `${who.username}/${where}.isAdmin`);
      assert.equal(acc.id, who.id, `${who.username}/${where}.id`);
    }
  }
});

test('Admin-Konten sind gegen Löschen, Umbenennen und Bann geschützt – unabhängig vom Namen', async () => {
  const boss = await ctx.createAdmin('ObersteInstanz');
  const other = await ctx.createAdmin('ZweiteInstanz');
  assert.equal((await ctx.api('DELETE', '/api/game/admin/user/ZweiteInstanz', { token: boss.token })).status, 400);
  const ren = await ctx.api('PATCH', '/api/game/admin/user/ZweiteInstanz/rename', { token: boss.token, body: { newUsername: 'Umbenannt' } });
  assert.equal(ren.status, 400);
  assert.equal((await send(boss.token, '/ban ZweiteInstanz test')).status, 400);
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: other.token })).status, 200);
  // Umbenennen auf den reservierten Admin-Namen ist ebenfalls gesperrt
  await ctx.createUser('kandidat');
  const toAdminName = await ctx.api('PATCH', '/api/game/admin/user/kandidat/rename', { token: boss.token, body: { newUsername: 'testadmin' } });
  assert.equal(toAdminName.status, 400);
});

test('provision-admin --revoke entzieht das Recht und beendet die Admin-Sitzung', async () => {
  const admin = await ctx.createAdmin('Kurzzeitchef');
  const { provisionAdmin } = require('../scripts/provision-admin');
  await provisionAdmin(ctx.db, { id: admin.id, revoke: true });
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: admin.token })).status, 401);
  const l = await login('Kurzzeitchef');
  assert.equal(l.json.account.isAdmin, false);
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: l.json.token })).status, 403);
});

// ── Fund 6 ─────────────────────────────────────────────────────────────────
test('ungültiges Token -> 401, fehlende Berechtigung -> 403', async () => {
  const forged = jwt.sign({ id: 1, tv: 0 }, 'x'.repeat(40), { algorithm: 'HS256' });
  assert.equal((await ctx.api('GET', '/api/game/status', { token: forged })).status, 401);
  assert.equal((await ctx.api('GET', '/api/game/load', { token: 'kaputt' })).status, 401);
  const u = await ctx.createUser('ohnerechte');
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: u.token })).status, 403);
});

// ── Fund 7 ─────────────────────────────────────────────────────────────────
test('POST /api/auth/logout widerruft das Token serverseitig', async () => {
  const u = await ctx.createUser('abmelder');
  assert.equal((await ctx.api('GET', '/api/game/status', { token: u.token })).status, 200);
  assert.equal((await ctx.api('POST', '/api/auth/logout', { token: u.token })).status, 200);
  assert.equal((await ctx.api('GET', '/api/game/status', { token: u.token })).status, 401);
  assert.equal((await ctx.api('POST', '/api/auth/logout', { token: u.token })).status, 401);
  const again = await login('abmelder');
  assert.equal((await ctx.api('GET', '/api/game/status', { token: again.json.token })).status, 200);
});

test('/ban widerruft die Tokens des Gebannten', async () => {
  const admin = await ctx.createAdmin('Bannchef');
  const u = await ctx.createUser('stoerer');
  assert.equal((await ctx.api('GET', '/api/game/status', { token: u.token })).status, 200);
  assert.equal((await send(admin.token, '/ban stoerer Spam')).status, 200);
  assert.equal((await ctx.api('GET', '/api/game/status', { token: u.token })).status, 401);
  // neu angemeldet: Spiel geht, Chat bleibt gesperrt (403, kein Logout-Grund)
  const l = await login('stoerer');
  assert.equal((await ctx.api('GET', '/api/game/status', { token: l.json.token })).status, 200);
  assert.equal((await send(l.json.token, 'hallo')).status, 403);
});
