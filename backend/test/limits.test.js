// CT-N9: Save-Größe und Registrierungen je IP und Tag begrenzt.
const { startApp } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');

let ctx;
test.before(async () => { ctx = await startApp(); });
test.after(() => ctx.close());

// ── CT-N9 ──────────────────────────────────────────────────────────────────
test('Spielstand über 512 KB wird abgewiesen', async () => {
  const u = await ctx.createUser('bigsave');
  const log = Array.from({ length: 400 }, (_, i) => ({ text: 'x'.repeat(1500), time: i }));
  const r = await ctx.api('POST', '/api/game/save', { token: u.token, body: { baseRevision: 0, gameData: { version: 13, stats: { lifetime: 1, lastSave: Date.now() }, log } } });
  assert.equal(r.status, 413, r.text);
});

test('höchstens 20 Registrierungen je IP und Tag (auch über mehrere 15-Minuten-Fenster)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ip = '192.0.2.77';
  const statuses = [];
  for (let i = 0; i < 21; i++) {
    if (i > 0 && i % 5 === 0) t.mock.timers.tick(16 * 60 * 1000); // nächstes Auth-Fenster
    const r = await ctx.api('POST', '/api/auth/register', { body: { username: `daily${i}`, password: 'long-enough-pass' }, headers: { 'X-Forwarded-For': ip } });
    statuses.push(r.status);
  }
  assert.deepEqual(statuses.slice(0, 20), Array(20).fill(201));
  assert.equal(statuses[20], 429);
});
