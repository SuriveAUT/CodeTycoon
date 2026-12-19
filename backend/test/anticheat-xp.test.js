// Fix-Welle 2, Fund 11: XP-Plausibilität – stats.xpEarned steigt nur zusammen mit einem Refactor (prestigeCount)
const { startApp } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/client-saves.json');

let ctx;
test.before(async () => { ctx = await startApp(); });
test.after(() => ctx.close());

const dbRun = (sql, params) => new Promise((res, rej) => ctx.db.run(sql, params, (e) => (e ? rej(e) : res())));
const dbGet = (sql, params) => new Promise((res, rej) => ctx.db.get(sql, params, (e, r) => (e ? rej(e) : res(r))));

// Server-Stand wie nach einem früheren Save: vor 10 Minuten, 9 Refactors, 209 XP (Werte aus der lateGame-Fixture)
async function userWithPreviousSave(name) {
  const u = await ctx.createUser(name);
  await dbRun('UPDATE users SET server_last_save_at = ?, prestige_score = 9, xp_earned = 209 WHERE id = ?', [Date.now() - 600_000, u.id]);
  return u;
}

function save(u, { xpEarned, prestigeCount }) {
  const data = structuredClone(fixtures.lateGame);
  data.stats.lastSave = Date.now();
  data.stats.xpEarned = xpEarned;
  data.stats.prestigeCount = prestigeCount;
  return ctx.api('POST', '/api/game/save', { token: u.token, body: { baseRevision: 0, gameData: data } });
}

test('XP steigen ohne neuen Refactor -> Account wird geflaggt', async () => {
  const u = await userWithPreviousSave('xpcheater');
  const r = await save(u, { xpEarned: 1e12, prestigeCount: 9 });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.account.flagged, true);
  assert.match(r.json.account.flagReason, /XP ohne Refactor/);
});

test('XP steigen mit neuem Refactor -> kein Flag', async () => {
  const u = await userWithPreviousSave('xplegit');
  const r = await save(u, { xpEarned: 900, prestigeCount: 10 });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.account.flagged, false, r.json.account.flagReason);
  assert.equal((await dbGet('SELECT xp_earned FROM users WHERE id = ?', [u.id])).xp_earned, 900);
});

test('gleiche XP ohne Refactor und erster Save ohne Server-Wert -> kein Flag', async () => {
  const same = await userWithPreviousSave('xpsame');
  assert.equal((await save(same, { xpEarned: 209, prestigeCount: 9 })).json.account.flagged, false);
  const fresh = await ctx.createUser('xpfirst'); // Alt-Save-Migration: noch kein xp_earned auf dem Server
  assert.equal((await save(fresh, { xpEarned: 5000, prestigeCount: 9 })).json.account.flagged, false);
});
