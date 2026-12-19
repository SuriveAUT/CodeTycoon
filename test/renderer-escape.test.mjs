// Fix-Welle 2, Fund 4: Werte aus einem (manipulierten) Spielstand dürfen im HTML der Renderer keine Markup-Injektion
// auslösen – weder direkt im Store (Renderer escapen) noch nach dem Laden (normalizeState filtert verschachtelt).
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { state, setState, normalizeState, defaultState } = await import('../src/store/gameState.js');
const { renderTabContent, renderCyberEventOverlay } = await import('../src/components/renderers.js');

const PAYLOAD = '"><img src=x onerror=alert(1)>';

function assertClean(html, where) {
  assert.ok(!/<img\b/i.test(html), `${where}: <img> injiziert`);
  assert.ok(!/onerror\s*=/i.test(html.replace(/&quot;|&#39;|&gt;|&lt;/g, '')) || !/<img/i.test(html), `${where}: onerror`);
  assert.ok(!html.includes(PAYLOAD), `${where}: Payload unverändert im HTML`);
}

function maliciousColonies() {
  return [
    { id: PAYLOAD, name: PAYLOAD, world: PAYLOAD, focus: PAYLOAD, level: PAYLOAD, stability: PAYLOAD },
    { id: 'c1', name: 'ok', world: 'mars', focus: 'industry', level: `1${PAYLOAD}`, stability: 50 },
  ];
}

test('Renderer escapen Kolonie-Level, -IDs und Flottenwerte direkt aus dem Store', () => {
  setState('selectedTab', 'expansion');
  setState('techs', [...new Set([...state.techs, 'freelance_platform'])]);
  setState('colonies', maliciousColonies());
  setState('stats', 'fleetLevel', PAYLOAD);
  setState('stats', 'prestigeCount', PAYLOAD);
  const html = renderTabContent();
  assert.match(html, /data-action="upgrade-colony"/, 'Kolonie-Karten werden gerendert');
  assertClean(html, 'expansion');
});

test('Cyber-Event-Overlay nimmt Anzeige-Felder aus der Definition, nicht aus dem Spielstand', () => {
  setState('cyberEvent', {
    id: 'ransomware', name: PAYLOAD, desc: PAYLOAD, type: 'interactive', color: PAYLOAD, icon: PAYLOAD,
    clicksRequired: PAYLOAD, clicksDone: PAYLOAD, startedAt: Date.now() - 1000, endsAt: Date.now() + 60_000,
  });
  const html = renderCyberEventOverlay();
  assertClean(html, 'cyber');
  assert.match(html, /cyber-panel/);
  setState('cyberEvent', { id: PAYLOAD, endsAt: Date.now() + 60_000 });
  assertClean(renderCyberEventOverlay(), 'cyber-unbekannt');
  setState('cyberEvent', null);
});

test('normalizeState filtert verschachtelte Felder (Kolonien, Event, Cyber-Event, Log, Listen)', () => {
  const s = normalizeState({
    ...defaultState(),
    colonies: maliciousColonies(),
    expeditions: [{ id: 'x', missionId: PAYLOAD, name: PAYLOAD, start: 0, end: 'bald', powerUsed: 1 }],
    event: { name: PAYLOAD, desc: { x: 1 }, duration: 'lang', effects: { scrap: PAYLOAD, ok: 2 } },
    cyberEvent: { id: 'ransomware', color: PAYLOAD, clicksDone: PAYLOAD, startedAt: 0, endsAt: Date.now() + 60_000 },
    log: [{ text: { evil: 1 }, time: 0 }, { text: 'hallo', time: 'x' }],
    achievements: ['ok_1', PAYLOAD],
    stocks: { neo: PAYLOAD, ok: 3 },
  });
  assert.equal(s.colonies.length, 1, 'Kolonie mit HTML-ID wird verworfen');
  assert.equal(s.colonies[0].level, 1);
  assert.equal(typeof s.colonies[0].stability, 'number');
  assert.deepEqual(s.expeditions, []);
  assert.deepEqual(s.event.effects, { ok: 2 });
  assert.equal(s.event.duration, 0);
  assert.equal(s.event.desc, '');
  assert.equal(s.cyberEvent.color, 'info');
  assert.equal(s.cyberEvent.clicksDone, 0);
  assert.deepEqual(s.log, [{ text: 'hallo', time: 0 }]);
  assert.deepEqual(s.achievements, ['ok_1']);
  assert.deepEqual(s.stocks, { ok: 3 });
});

test('normalizeState lässt echte Client-Spielstände in den verschachtelten Feldern unverändert', async (t) => {
  const { readFileSync } = await import('node:fs');
  const { isDeepStrictEqual } = await import('node:util');
  const fixtures = JSON.parse(readFileSync(new URL('../backend/test/fixtures/client-saves.json', import.meta.url), 'utf8'));
  const realNow = Date.now;
  Date.now = () => 1; // keine Ablauf-Logik (Boost/Event enden) in diesem Vergleich
  t.after(() => { Date.now = realNow; });
  const KEYS = ['colonies', 'expeditions', 'event', 'cyberEvent', 'decision', 'log', 'stocks', 'achievements', 'ownedChips',
    'equippedChips', 'protocolCooldowns', 'chronicleUpgrades', 'doctrine', 'activeProtocol', 'operationsMode', 'selectedTab', 'boost'];
  for (const [phase, entry] of Object.entries(fixtures.saves || fixtures)) {
    const save = entry.save || entry;
    const n = normalizeState(structuredClone(save));
    for (const k of KEYS) if (save[k] !== undefined) assert.ok(isDeepStrictEqual(n[k], save[k]), `${phase}.${k} verändert`);
  }
});
