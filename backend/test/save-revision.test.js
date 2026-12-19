// Fix-Welle 6: Server-Revision (Compare-and-Swap). Ein Save gelingt nur mit baseRevision == aktuelle Revision;
// das UPDATE prüft und erhöht die Revision in einem Statement. Sonst 409 mit dem aktuellen Cloud-Stand.
const { startApp } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/client-saves.json');

let ctx;
test.before(async () => { ctx = await startApp(); });
test.after(() => ctx.close());

const dbRun = (sql, params) => new Promise((res, rej) => ctx.db.run(sql, params, (e) => (e ? rej(e) : res())));
const dbGet = (sql, params) => new Promise((res, rej) => ctx.db.get(sql, params, (e, r) => (e ? rej(e) : res(r))));

function saveData(clicks) {
  const data = structuredClone(fixtures.early);
  data.stats.lastSave = Date.now();
  data.stats.manualClicks = clicks;
  return data;
}
const post = (u, body) => ctx.api('POST', '/api/game/save', { token: u.token, body });

test('Erster Save mit baseRevision 0 ergibt Revision 1, GET liefert sie mit', async () => {
  const u = await ctx.createUser('rev_first');
  const before = await ctx.api('GET', '/api/game/load', { token: u.token });
  assert.equal(before.status, 200);
  assert.equal(before.json.gameData, null);
  assert.equal(before.json.revision, 0);
  const r = await post(u, { baseRevision: 0, gameData: saveData(1) });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.revision, 1);
  const load = await ctx.api('GET', '/api/game/load', { token: u.token });
  assert.equal(load.json.revision, 1);
  assert.equal(load.json.gameData.stats.manualClicks, 1);
});

test('Erfolg ergibt revision + 1', async () => {
  const u = await ctx.createUser('rev_plus');
  await dbRun('UPDATE users SET game_save = ?, save_revision = 5 WHERE id = ?', [JSON.stringify(saveData(5)), u.id]);
  const r = await post(u, { baseRevision: 5, gameData: saveData(6) });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.revision, 6);
  assert.equal((await dbGet('SELECT save_revision FROM users WHERE id = ?', [u.id])).save_revision, 6);
});

test('Abweichende baseRevision ergibt 409 mit dem aktuellen Cloud-Stand und schreibt nichts', async () => {
  const u = await ctx.createUser('rev_conflict');
  const cloud = saveData(42);
  await dbRun('UPDATE users SET game_save = ?, save_revision = 3 WHERE id = ?', [JSON.stringify(cloud), u.id]);
  const r = await post(u, { baseRevision: 2, gameData: saveData(7) });
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.code, 'revision-conflict');
  assert.equal(r.json.revision, 3);
  assert.equal(r.json.gameData.stats.manualClicks, 42);
  const row = await dbGet('SELECT game_save, save_revision FROM users WHERE id = ?', [u.id]);
  assert.equal(row.save_revision, 3);
  assert.equal(JSON.parse(row.game_save).stats.manualClicks, 42, 'Cloud-Stand unverändert');
  // Ein abgelehnter Save zählt nicht für den Mindestabstand: die Auflösung darf sofort senden
  const retry = await post(u, { baseRevision: 3, gameData: saveData(8) });
  assert.equal(retry.status, 200, retry.text);
  assert.equal(retry.json.revision, 4);
});

test('Fehlende oder ungültige baseRevision ergibt 400', async () => {
  const u = await ctx.createUser('rev_missing');
  for (const baseRevision of [undefined, -1, 1.5, '0', null]) {
    const r = await post(u, { baseRevision, gameData: saveData(1) });
    assert.equal(r.status, 400, `baseRevision=${baseRevision}: ${r.text}`);
  }
  assert.equal((await dbGet('SELECT game_save FROM users WHERE id = ?', [u.id])).game_save, null);
});

test('Paralleler Doppel-POST auf dieselbe Revision: genau einer gewinnt, der andere bekommt 409', async () => {
  const u = await ctx.createUser('rev_parallel');
  const [a, b] = await Promise.all([
    post(u, { baseRevision: 0, gameData: saveData(100) }),
    post(u, { baseRevision: 0, gameData: saveData(200) }),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [200, 409], `${a.text} / ${b.text}`);
  const winner = a.status === 200 ? a : b;
  const loser = a.status === 200 ? b : a;
  assert.equal(winner.json.revision, 1);
  assert.equal(loser.json.revision, 1);
  const row = await dbGet('SELECT game_save, save_revision FROM users WHERE id = ?', [u.id]);
  assert.equal(row.save_revision, 1);
  const stored = JSON.parse(row.game_save).stats.manualClicks;
  assert.equal(loser.json.gameData.stats.manualClicks, stored, '409 liefert den Stand des Gewinners');
  assert.equal(stored, (a.status === 200 ? 100 : 200));
});

test('Beschädigtes Alt-JSON beim Laden: 500, der Prozess läuft weiter', async () => {
  const u = await ctx.createUser('rev_corrupt');
  await dbRun('UPDATE users SET game_save = ?, save_revision = 1 WHERE id = ?', ['{"stats": kaputt', u.id]);
  const r = await ctx.api('GET', '/api/game/load', { token: u.token });
  assert.equal(r.status, 500, r.text);
  assert.equal(r.json.code, 'save-corrupt');
  // Server antwortet weiter
  const again = await ctx.api('GET', '/api/game/status', { token: u.token });
  assert.equal(again.status, 200);
  // Konflikt mit beschädigtem Cloud-Stand: 409 ohne Absturz, gameData null
  const c = await post(u, { baseRevision: 0, gameData: saveData(1) });
  assert.equal(c.status, 409, c.text);
  assert.equal(c.json.gameData, null);
  assert.equal(c.json.corrupt, true);
});

test('Admin-Änderung am Spielstand erhöht die Revision (offene Clients bekommen einen Konflikt)', async () => {
  const admin = await ctx.createAdmin('RevChefin');
  const u = await ctx.createUser('rev_admin_target');
  const first = await post(u, { baseRevision: 0, gameData: saveData(1) });
  assert.equal(first.json.revision, 1);
  const patch = await ctx.api('PATCH', `/api/game/admin/user/${u.username}/data`, { token: admin.token, body: { game_save: saveData(99) } });
  assert.equal(patch.status, 200, patch.text);
  assert.equal((await dbGet('SELECT save_revision FROM users WHERE id = ?', [u.id])).save_revision, 2);
});

test('Veraltete Revision kurz nach einem Save: 409 (nicht 429); passende Revision unterliegt dem Mindestabstand', async () => {
  const u = await ctx.createUser('rev_gap');
  const first = await post(u, { baseRevision: 0, gameData: saveData(1) });
  assert.equal(first.status, 200, first.text);
  const stale = await post(u, { baseRevision: 0, gameData: saveData(2) });
  assert.equal(stale.status, 409, 'zweites Fenster erfährt sofort vom Konflikt');
  assert.equal(stale.json.revision, 1);
  const tooFast = await post(u, { baseRevision: 1, gameData: saveData(3) });
  assert.equal(tooFast.status, 429);
});
