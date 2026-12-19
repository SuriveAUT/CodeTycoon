// Test-Paket 9 (Fix-Welle 3): Escape-Prüfung am geparsten DOM statt per Regex. parse5 parst das Renderer-HTML wie
// ein Browser; geprüft wird, dass Fremdwerte (Namen anderer Spieler, Admin-Daten, manipulierte Saves) nur als Text
// bzw. als exakt dekodierter Attributwert ankommen – keine neuen Elemente, keine Event-Handler, keine Skript-URLs.
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFragment } from 'parse5';

const { state, setState } = await import('../src/store/gameState.js');
const { renderTabContent, setAdminUsers, setAdminSelectedUser, renderAdminUserEditor } = await import('../src/components/renderers.js');
const { AstraforgeAPI } = await import('../src/lib/api-client.js');

const PAYLOADS = [
  '"><img src=x onerror=alert(1)>',
  "' onmouseover='alert(1)' x='",
  'javascript:alert(1)',
  '</textarea><script>alert(1)</script>',
  '<svg/onload=alert(1)>',
  '&quot;&lt;b&gt;',
];
const FORBIDDEN_TAGS = new Set(['script', 'img', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'form', 'style']);
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'srcset', 'poster']);

function walk(node, visit) {
  visit(node);
  for (const child of node.childNodes || []) walk(child, visit);
  if (node.content) walk(node.content, visit); // <template>
}

// Prüft das DOM und liefert alle Attributwerte (dekodiert) und den Text
function inspect(html, where) {
  const root = parseFragment(html);
  const attrs = [];
  const elements = [];
  let text = '';
  walk(root, (n) => {
    if (n.nodeName === '#text') { text += n.value; return; }
    if (!n.tagName) return;
    elements.push({ tag: n.tagName, attrs: Object.fromEntries((n.attrs || []).map(a => [a.name, a.value])) });
    assert.ok(!FORBIDDEN_TAGS.has(n.tagName), `${where}: Element <${n.tagName}> im DOM`);
    if (n.tagName === 'svg') {
      // Icons kommen aus dem Code; Fremdwerte dürfen dort nie landen
      for (const p of PAYLOADS) assert.ok(!JSON.stringify(n.attrs).includes('alert(1)'), `${where}: Payload in SVG ${p}`);
    }
    for (const a of n.attrs || []) {
      attrs.push({ tag: n.tagName, name: a.name, value: a.value });
      assert.ok(!/^on/i.test(a.name), `${where}: Event-Handler-Attribut ${a.name} an <${n.tagName}>`);
      if (URL_ATTRS.has(a.name.toLowerCase())) {
        assert.match(a.value, /^(https:\/\/|#|\/(?!\/)|blob:)/, `${where}: unsichere URL ${a.name}="${a.value}"`);
        assert.ok(!/^\s*(javascript|data|vbscript):/i.test(a.value), `${where}: Skript-URL in ${a.name}`);
      }
      if (a.name === 'style') assert.ok(!/url\s*\(|expression\s*\(|javascript:/i.test(a.value), `${where}: style="${a.value}"`);
    }
  });
  return { attrs, elements, text };
}

test('Bestenliste: fremde Namen landen exakt im Attribut und als Text, nie als Markup oder URL', () => {
  setState('cache', 'leaderboard', PAYLOADS.map((p, i) => ({ username: p, xp_earned: i, prestige_score: i, badges: 1 })));
  setState('selectedTab', 'account');
  const { attrs, text } = inspect(renderTabContent(), 'account');
  const ids = attrs.filter(a => a.name === 'data-id' && a.tag === 'button').map(a => a.value);
  for (const p of PAYLOADS) {
    assert.ok(ids.includes(p), `data-id dekodiert nicht exakt zu ${p}: ${JSON.stringify(ids)}`);
    assert.ok(text.includes(p), `Name ${p} nicht als Text`);
  }
  // Links im Account-Tab: nur feste https-Ziele oder interne Icon-Verweise (<use href="#icon-…">)
  const hrefs = attrs.filter(a => a.name === 'href').map(a => a.value);
  assert.ok(hrefs.length > 0 && hrefs.every(h => h.startsWith('https://') || /^#icon-[a-z0-9_-]+$/.test(h)), `hrefs: ${hrefs}`);
});

test('Admin-Ansicht: geflaggte Konten und Editor mit fremdem Spielstand', () => {
  const prevAdmin = AstraforgeAPI.isAdmin;
  AstraforgeAPI.isAdmin = true;
  try {
    setAdminUsers(PAYLOADS.map((p, i) => ({ username: p, prestige_score: p, total_scrap: i, flag_reason: p })));
    const evilSave = { resources: { scrap: PAYLOADS[0] }, buildings: { [PAYLOADS[1]]: PAYLOADS[0] }, stats: { lifetime: PAYLOADS[3] }, techs: PAYLOADS, projects: PAYLOADS, artifacts: PAYLOADS };
    const user = { username: PAYLOADS[1], created_at: PAYLOADS[0], prestige_score: PAYLOADS[4], total_scrap: 1, game_save: JSON.stringify(evilSave) };
    setAdminSelectedUser(user);
    setState('selectedTab', 'admin');
    const { attrs } = inspect(renderTabContent(), 'admin');
    const names = attrs.filter(a => a.name === 'data-username').map(a => a.value);
    for (const p of PAYLOADS) assert.ok(names.includes(p), `data-username ${p}`);
    const editor = inspect(renderAdminUserEditor(user), 'admin-editor');
    const values = editor.elements.filter(e => e.tag === 'input' && e.attrs.type === 'number').map(e => e.attrs.value);
    assert.ok(values.length > 5, 'Zahlenfelder gerendert');
    assert.ok(values.every(v => /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(v)), `Zahlenfelder enthalten nur Zahlen: ${values}`);
  } finally {
    AstraforgeAPI.isAdmin = prevAdmin;
    setAdminUsers([]);
    setAdminSelectedUser(null);
  }
});

test('Community: Ranking, Ehrentafel und Projekte mit fremden Namen', () => {
  const week = { id: '2026-12-14', start: Date.now() - 86400e3, end: Date.now() + 86400e3 };
  const rows = PAYLOADS.map((p, i) => ({ username: p, value: i + 1 }));
  setState('cache', 'community', {
    week,
    ranking: { code: rows, research: rows, refactor: rows, xp: rows, lab: rows },
    awards: PAYLOADS.map((p) => ({ week: week.id, category: 'code', username: p })),
    completed: PAYLOADS.map((p, i) => ({ name: p, contributors: i, completedAt: Date.now() })),
    project: { id: 1, name: PAYLOADS[0], desc: PAYLOADS[3], progress: {}, goal: {}, contributors: 1 },
    projectsDone: 1,
  });
  setState('selectedTab', 'community');
  const { text } = inspect(renderTabContent(), 'community');
  assert.ok(PAYLOADS.some(p => text.includes(p)), 'Namen erscheinen als Text');
});

test('Börse: Fehlertext des Servers im Handelsstatus bleibt Text', () => {
  setState('techs', [...new Set([...state.techs, 'stock_exchange', 'freelance_platform'])]);
  setState('stockMarket', 'lastTrade', { seq: 1, stockId: PAYLOADS[0], shares: PAYLOADS[1], direction: 'buy', status: 'rejected', error: PAYLOADS[3] });
  setState('selectedTab', 'market');
  const { text, attrs } = inspect(renderTabContent(), 'market');
  assert.ok(text.includes(PAYLOADS[3]));
  assert.equal(attrs.find(a => a.name === 'data-trade-status')?.value, 'rejected');
});

test('Selbsttest: der DOM-Prüfer erkennt echte Injektionen', () => {
  assert.throws(() => inspect('<div data-x=""><img src=x onerror=alert(1)>"></div>', 'probe'), /<img>/);
  assert.throws(() => inspect('<a href="javascript:alert(1)">x</a>', 'probe'), /unsichere URL/);
  assert.throws(() => inspect("<b title='' onmouseover='alert(1)'>x</b>", 'probe'), /Event-Handler/);
  assert.throws(() => inspect('<div style="background:url(javascript:alert(1))"></div>', 'probe'), /style=/);
});
