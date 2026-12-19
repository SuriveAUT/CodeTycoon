// Fix-Welle 6: Rennen zwischen parallelen Saves. Eigene Datei, damit der IP-Limiter (20 Saves/min) nicht mit
// save-revision.test.js geteilt wird.
const { startApp } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/client-saves.json');

let ctx;
test.before(async () => { ctx = await startApp(); });
test.after(() => ctx.close());

const dbGet = (sql, params) => new Promise((res, rej) => ctx.db.get(sql, params, (e, r) => (e ? rej(e) : res(r))));
function saveData(clicks) {
  const data = structuredClone(fixtures.early);
  data.stats.lastSave = Date.now();
  data.stats.manualClicks = clicks;
  return data;
}
const post = (u, body) => ctx.api('POST', '/api/game/save', { token: u.token, body });

test('Viele parallele POSTs auf dieselbe Revision: ein 200, sonst nur 409 (kein 429 durch den Mindestabstand)', async () => {
  const u = await ctx.createUser('rev_parallel_many');
  const results = await Promise.all([1, 2, 3, 4, 5, 6].map(n => post(u, { baseRevision: 0, gameData: saveData(n) })));
  const statuses = results.map(r => r.status).sort();
  assert.deepEqual(statuses, [200, 409, 409, 409, 409, 409], results.map(r => r.text).join(' / '));
  assert.equal((await dbGet('SELECT save_revision FROM users WHERE id = ?', [u.id])).save_revision, 1);
});

test('Zweiter Save liest noch die alte Revision, der erste ist schon durch: 409 statt 429', async () => {
  const u = await ctx.createUser('rev_race_stale_read');
  const originalGet = ctx.db.get;
  let delayed = 0;
  ctx.db.get = function (sql, params, cb) {
    if (typeof cb === 'function' && /server_last_save_at/.test(sql) && delayed++ === 1) {
      return originalGet.call(this, sql, params, (err, row) => setTimeout(() => cb(err, row), 400));
    }
    return originalGet.apply(this, arguments);
  };
  try {
    const [a, b] = await Promise.all([
      post(u, { baseRevision: 0, gameData: saveData(1) }),
      post(u, { baseRevision: 0, gameData: saveData(2) }),
    ]);
    assert.equal(delayed, 2);
    assert.deepEqual([a.status, b.status].sort(), [200, 409], `${a.text} / ${b.text}`);
    const loser = a.status === 409 ? a : b;
    assert.equal(loser.json.code, 'revision-conflict');
    assert.equal(loser.json.revision, 1);
  } finally {
    ctx.db.get = originalGet;
  }
});
