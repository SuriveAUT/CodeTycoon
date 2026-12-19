// CT-N7 (Chat), CT-N8 (Sitzungen, Admin aus DB, Passwortregel)
const { startApp } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

let ctx;
let admin;
test.before(async () => {
  ctx = await startApp();
  admin = await ctx.createAdmin('BossAccount');
});
test.after(() => ctx.close());

const send = (token, message, ip = '203.0.113.50') => ctx.api('POST', '/api/chat/send', { token, body: { message }, headers: { 'X-Forwarded-For': ip } });

// ── CT-N8 ──────────────────────────────────────────────────────────────────
test('Admin-Passwortreset macht alte Tokens des Nutzers ungültig', async () => {
  const u = await ctx.createUser('resetme');
  assert.equal((await ctx.api('GET', '/api/game/status', { token: u.token })).status, 200);
  const r = await ctx.api('PATCH', '/api/game/admin/user/resetme/data', { token: admin.token, body: { new_password: 'a-brand-new-password' } });
  assert.equal(r.status, 200, r.text);
  assert.equal((await ctx.api('GET', '/api/game/status', { token: u.token })).status, 401, 'altes Token gilt noch');
  const login = await ctx.api('POST', '/api/auth/login', { body: { username: 'resetme', password: 'a-brand-new-password' }, headers: { 'X-Forwarded-For': '198.51.100.200' } });
  assert.equal(login.status, 200);
  assert.equal((await ctx.api('GET', '/api/game/status', { token: login.json.token })).status, 200);
});

test('Token eines gelöschten Accounts wird abgewiesen', async () => {
  const u = await ctx.createUser('deleteme');
  assert.equal((await ctx.api('DELETE', '/api/game/admin/user/deleteme', { token: admin.token })).status, 200);
  assert.equal((await ctx.api('GET', '/api/game/status', { token: u.token })).status, 401);
});

test('Admin-Recht kommt aus der DB, nicht aus dem Token-Claim', async () => {
  const u = await ctx.createUser('notadmin');
  // gültig signiertes Token (Schlüssel bekannt, z. B. Insider) mit fremdem Namen im Claim
  const forged = jwt.sign({ id: u.id, username: 'BossAccount', tv: 0 }, process.env.JWT_SECRET, { algorithm: 'HS256' });
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: forged })).status, 403);
  assert.equal((await ctx.api('GET', '/api/game/admin/flagged', { token: admin.token })).status, 200);
});

test('neue Passwörter brauchen mindestens 10 Zeichen', async () => {
  const r = await ctx.api('POST', '/api/auth/register', { body: { username: 'shortpw', password: 'abc123' }, headers: { 'X-Forwarded-For': '198.51.100.201' } });
  assert.equal(r.status, 400);
  const p = await ctx.api('PATCH', '/api/game/admin/user/notadmin/data', { token: admin.token, body: { new_password: 'short' } });
  assert.equal(p.status, 400);
});

// ── CT-N7 ──────────────────────────────────────────────────────────────────
test('/me unterliegt dem Cooldown (kein Flooding über Befehle)', async () => {
  const u = await ctx.createUser('flooder');
  assert.equal((await send(u.token, '/me winkt')).status, 200);
  assert.equal((await send(u.token, '/me winkt nochmal')).status, 429);
  assert.equal((await send(u.token, 'hallo')).status, 429);
});

test('/ban sperrt den Chat, /unban gibt ihn frei', async () => {
  const u = await ctx.createUser('spammer');
  assert.equal((await send(admin.token, '/ban spammer Spam')).status, 200);
  // Bann widerruft die Sitzung (Fix-Welle 2, Fund 7) – nach neuem Login bleibt der Chat gesperrt
  assert.equal((await send(u.token, 'immer noch da')).status, 401);
  const relog = await ctx.api('POST', '/api/auth/login', { body: { username: 'spammer', password: 'correct-horse-battery' }, headers: { 'X-Forwarded-For': '198.51.100.210' } });
  assert.equal(relog.status, 200);
  const token = relog.json.token;
  const blocked = await send(token, 'immer noch da');
  assert.equal(blocked.status, 403);
  assert.equal((await send(token, '/me versucht es')).status, 403);
  assert.equal((await send(admin.token, '/unban spammer')).status, 200);
  assert.equal((await send(token, 'wieder da')).status, 200);
});
