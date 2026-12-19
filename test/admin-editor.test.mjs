// CT-N1: Der Admin-Editor rendert Werte aus fremden Spielständen. Kein Wert darf aus dem Attribut ausbrechen.
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { renderAdminUserEditor } = await import('../src/components/renderers.js');

const PAYLOAD = '"><img src=x onerror=alert(document.domain)>';

function maliciousUser() {
  const save = {
    resources: { scrap: PAYLOAD },
    buildings: { intern: PAYLOAD },
    stats: {
      projectsBuilt: PAYLOAD, expeditionsDone: PAYLOAD, manualClicks: PAYLOAD,
      fleetXP: PAYLOAD, fleetLevel: PAYLOAD, lifetime: PAYLOAD, prestigeCount: PAYLOAD,
    },
    chronicle: PAYLOAD,
    mainframeSlots: PAYLOAD,
    techs: PAYLOAD,           // kein Array
    projects: [PAYLOAD],
    artifacts: null,
  };
  return {
    username: 'attacker',
    created_at: '2026-12-19',
    prestige_score: PAYLOAD,
    total_scrap: PAYLOAD,
    flag_reason: PAYLOAD,
    flagged: 1,
    game_save: JSON.stringify(save),
  };
}

test('Admin-Editor: kein HTML aus dem Spielstand landet unescaped im Markup', () => {
  const html = renderAdminUserEditor(maliciousUser());
  assert.ok(!html.includes('<img'), 'rohes <img> im Markup');
  // Text-Felder (Flag-Grund) zeigen den Wert escaped an
  assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(document.domain)&gt;'));
});

test('Admin-Editor: alle Zahlenfelder enthalten nur Zahlen', () => {
  const html = renderAdminUserEditor(maliciousUser());
  const values = [...html.matchAll(/<input id="[^"]*" class="input" type="number" value="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(values.length > 10, `zu wenige Zahlenfelder gefunden: ${values.length}`);
  for (const v of values) assert.match(v, /^-?\d+(\.\d+)?(e[+-]?\d+)?$/, `kein Zahlenwert: ${v}`);
});

test('Admin-Editor: legitime Werte bleiben erhalten', () => {
  const html = renderAdminUserEditor({
    username: 'alice', prestige_score: 7, total_scrap: 1234.5, flag_reason: '', flagged: 0,
    game_save: JSON.stringify({ stats: { projectsBuilt: 42 }, chronicle: 9, buildings: {} }),
  });
  assert.match(html, /id="admin-editor-prestige" class="input" type="number" value="7"/);
  assert.match(html, /id="admin-ed-stat-projectsBuilt" class="input" type="number" value="42"/);
  assert.match(html, /id="admin-ed-chronicle" class="input" type="number" value="9"/);
});
