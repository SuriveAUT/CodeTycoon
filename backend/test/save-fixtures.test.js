// Fix-Welle 2, Fund 1: echte Client-Spielstände (test/fixtures/client-saves.mjs, erzeugt mit scripts/gen-save-fixtures.mjs)
// gehen über die echte API durch – Speichern liefert 200 und Laden gibt exakt denselben Spielstand zurück.
const { startApp } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/client-saves.json');

let ctx;
test.before(async () => { ctx = await startApp(); });
test.after(async () => { await ctx.close(); });

test('alle Spielphasen lassen sich speichern und unverändert laden', async () => {
  let n = 0;
  for (const [name, save] of Object.entries(fixtures)) {
    const user = await ctx.createUser(`fixture_${n++}`);
    const res = await ctx.api('POST', '/api/game/save', { token: user.token, body: { baseRevision: 0, gameData: save } });
    assert.equal(res.status, 200, `${name}: ${res.text}`);
    const loaded = await ctx.api('GET', '/api/game/load', { token: user.token });
    assert.deepStrictEqual(loaded.json.gameData, save, name);
  }
});

test('laufende Sprints als String-ID (sp_manual, ms_sovereign, Woche) werden angenommen', async () => {
  for (const id of ['sp_manual', 'ms_sovereign', 'wk:2026-12-14']) {
    const user = await ctx.createUser(`sprint_${id.replace(/[^a-z0-9]/gi, '')}`);
    const res = await ctx.api('POST', '/api/game/save', { token: user.token, body: { baseRevision: 0, gameData: { ...fixtures.afterRefactor, challenge: id } } });
    assert.equal(res.status, 200, `${id}: ${res.text}`);
  }
});
