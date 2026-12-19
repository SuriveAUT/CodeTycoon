// CT-N1/CT-N9: Das serverseitige Save-Schema muss echte Client-Spielstände akzeptieren (sonst kein Cloud-Save mehr)
// und alle Spiel-IDs müssen dem ID-Muster entsprechen.
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { validateSave, sanitizeSave, TOP_LEVEL } = require('../backend/lib/saveValidation.js');
const { defaultState, normalizeState } = await import('../src/store/gameState.js');
const data = {
  buildings: (await import('../src/data/buildings.js')).BUILDINGS,
  techs: (await import('../src/data/techs.js')).TECHS,
  projects: (await import('../src/data/projects.js')).PROJECTS,
  artifacts: (await import('../src/data/artifacts.js')).ARTIFACTS,
  chips: (await import('../src/data/chips.js')).CHIPS,
  challenges: (await import('../src/data/challenges.js')).CHALLENGES,
  mandateSprints: (await import('../src/data/challenges.js')).MANDATE_SPRINTS,
  misc: await import('../src/data/misc.js'),
};

function clientSnapshot(state) {
  const snap = JSON.parse(JSON.stringify(state));
  delete snap.stockMarket;
  delete snap.cache;
  return snap;
}

test('jedes Top-Level-Feld des Client-Spielstands ist im Server-Schema bekannt', () => {
  const keys = Object.keys(clientSnapshot(defaultState()));
  const unknown = keys.filter((k) => !(k in TOP_LEVEL));
  assert.deepEqual(unknown, []);
});

test('frischer und normalisierter Client-Spielstand besteht die Prüfung unverändert', () => {
  for (const s of [defaultState(), normalizeState(defaultState())]) {
    const snap = clientSnapshot(s);
    assert.equal(validateSave(snap), null);
    assert.deepEqual(sanitizeSave(snap), snap);
  }
});

test('Spielstand mit Fortschritt (alle IDs gesetzt) besteht die Prüfung', () => {
  const s = clientSnapshot(defaultState());
  s.techs = data.techs.map((t) => t.id);
  s.projects = data.projects.map((p) => p.id);
  s.artifacts = data.artifacts.map((a) => a.id);
  s.ownedChips = (data.chips || []).map((c) => c.id);
  s.challengesDone = [...data.challenges, ...data.mandateSprints].map((c) => c.id).concat('wk:2026-W51');
  s.achievements = data.misc.ACHIEVEMENTS.map((a) => a.id);
  s.prestigeMilestones = data.misc.PRESTIGE_MILESTONES.map((m) => m.id);
  s.doctrine = data.misc.DOCTRINES[0].id;
  s.activeProtocol = data.misc.PROTOCOLS[0].id;
  s.operationsMode = data.misc.OPERATIONS_MODES[0].id;
  for (const u of data.misc.CHRONICLE_UPGRADES) s.chronicleUpgrades[u.id] = 3;
  s.stats.releasedEver = s.projects.slice();
  for (const b of data.buildings) s.buildings[b.id] = 123;
  s.stats.prestigeCount = 42;
  s.stats.xpEarned = 1.5e30;
  assert.equal(validateSave(s), null);
});

test('Angriffe aus dem Audit werden abgewiesen', () => {
  const base = () => clientSnapshot(defaultState());
  const cases = {
    'String in stats.projectsBuilt': (s) => { s.stats.projectsBuilt = '"><img src=x onerror=alert(1)>'; },
    'String in buildings': (s) => { s.buildings.intern = '<svg onload=x>'; },
    'String in chronicle': (s) => { s.chronicle = '1"><script>'; },
    'String in mainframeSlots': (s) => { s.mainframeSlots = 'x'; },
    'HTML als Tech-ID': (s) => { s.techs = ['<img src=x>']; },
    'Infinity': (s) => { s.resources.scrap = Infinity; },
    'negativer Ressourcenwert': (s) => { s.resources.scrap = -1; },
    'Prototyp-Schlüssel': (s) => { s.lab = JSON.parse('{"__proto__": {"x": 1}}'); },
    'zu langer Text': (s) => { s.log = [{ text: 'a'.repeat(5000), time: 1 }]; },
    'zu tief verschachtelt': (s) => { let o = {}; s.coding = o; for (let i = 0; i < 30; i++) { o.a = {}; o = o.a; } },
    'stats kein Objekt': (s) => { s.stats = 'x'; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const s = base();
    mutate(s);
    assert.notEqual(validateSave(s), null, name);
  }
});

test('unbekannte Top-Level-Felder werden verworfen, null in Zahlen wird 0', () => {
  const s = clientSnapshot(defaultState());
  s.evil = '<img src=x onerror=1>';
  s.buildings.intern = null;
  s.stats.projectsBuilt = null;
  assert.equal(validateSave(s), null);
  const clean = sanitizeSave(s);
  assert.ok(!('evil' in clean));
  assert.equal(clean.buildings.intern, 0);
  assert.equal(clean.stats.projectsBuilt, 0);
});
