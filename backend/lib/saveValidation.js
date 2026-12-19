// Serverseitige Prüfung eines Spielstands vor dem Speichern (CT-N1, CT-N9, Fix-Welle 2).
//
// Der Spielstand kommt vollständig vom Client. Er wird später im Admin-Editor, im Profil und in der Rangliste
// angezeigt – daher gilt:
//   1. Struktur: nur JSON-Objekte/-Arrays/-Werte, begrenzte Tiefe, Knotenzahl, String- und Schlüssellänge,
//      keine Prototyp-Schlüssel (__proto__, constructor, prototype), nur endliche Zahlen.
//   2. Verschachtelte Allowlist (SCHEMA): jedes bekannte Feld hat einen Typ, bis hinunter zu Standorten, Aufträgen,
//      Events, Sprints, Labor, Mails usw. Ein falscher Typ lehnt den Spielstand ab; unbekannte Felder werden auf jeder
//      Ebene verworfen (sanitizeSave), nicht gespeichert.
//   3. IDs (Techs, Releases, Sprints, Standorte, …) müssen ID_PATTERN erfüllen, freie Texte (Namen, Beschreibungen,
//      Log) sind längenbegrenzt. Escaping beim Anzeigen bleibt trotzdem Pflicht (renderers.js).
//
// Das Schema spiegelt snapshotState() aus src/store/gameState.js. test/save-fixtures.test.mjs erzeugt echte
// Spielstände aus der Engine (alle Phasen, laufende Sprints, Standorte, Events, Börse …) und prüft, dass sie
// angenommen werden und sanitizeSave nichts davon verwirft – neue Client-Felder müssen hier ergänzt werden.
//
// validateSave(data) liefert eine Fehlermeldung oder null; sanitizeSave(data) liefert eine bereinigte Kopie.

// Mit dem Client geteilte Grenzen (src/store/gameState.js importiert dieselbe Datei, Fix-Welle 3 Fund 8)
const { BOOST_QUEUE_MAX } = require('./sharedLimits.json');

const LIMITS = Object.freeze({
  maxDepth: 12,
  maxNodes: 100_000,
  maxStringLength: 2_000,
  maxKeyLength: 100,
  maxArrayLength: 5_000,
  maxIdLength: 64,
  maxPrestige: 10_000,
});

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ID_PATTERN = /^[A-Za-z0-9_:.\-]+$/;

// ── Schema-Bausteine ────────────────────────────────────────────────────────
// Zahlen dürfen null sein (JSON.stringify macht aus NaN null); sanitizeSave setzt sie auf 0. Bei nullable(...) bleibt
// null erhalten (Feld darf wirklich null sein).
const num = Object.freeze({ kind: 'number' });
const count = Object.freeze({ kind: 'number', min: 0 });
const int = Object.freeze({ kind: 'int', min: 0 });
const bool = Object.freeze({ kind: 'bool' });
const str = (max = 100, pattern = null) => Object.freeze({ kind: 'string', max, pattern });
const id = str(LIMITS.maxIdLength, ID_PATTERN);
const text = str(LIMITS.maxStringLength);
const nullable = (schema) => Object.freeze({ ...schema, nullable: true });
// Objekt mit festen Feldern; unbekannte Schlüssel werden verworfen
const obj = (fields) => Object.freeze({ kind: 'object', fields });
// Objekt mit freien Schlüsseln (IDs) und einheitlichem Werttyp
const map = (values, keyPattern = ID_PATTERN) => Object.freeze({ kind: 'map', values, keyPattern });
const arr = (items, max = LIMITS.maxArrayLength) => Object.freeze({ kind: 'array', items, max });
const oneOf = (...options) => Object.freeze({ kind: 'oneOf', options });
const literal = (...values) => Object.freeze({ kind: 'literal', values });

const countMap = map(count);
const numMap = map(num);
const idList = arr(id);
const effects = map(num);
const resourceCost = map(count);

// Sprint-ID: regulär (sp_…), Vorstand (ms_…) oder Woche (wk:YYYY-MM-DD) – immer ein String, nie ein Objekt
const challengeId = id;

const STATS = obj({
  lifetime: count,
  total: countMap,
  totalAtLastPrestige: countMap,
  max: countMap,
  projectsBuilt: count,
  expeditionsDone: count,
  prestigeCount: count,
  manualClicks: count,
  protocolsUsed: count,
  questsDone: count,
  decisionsMade: count,
  fleetXP: count,
  fleetLevel: count,
  hiresTotal: count,
  techsLearned: count,
  bugsFixed: count,
  stockTrades: count,
  sprintsDone: count,
  xpEarned: count,
  releasedEver: idList,
  bestRunScrap: count,
  longAbsences: count,
  labHours: count,
  parMarks: arr(count, 50),
  run30: obj({ run: count, at: count, scrap: count, done: bool }),
  xpLog: arr(obj({ t: count, xp: count }), 200),
  treeDone: count,
  treeDoneRun: count,
  runStartedAt: count,
  lastSave: count,
  firstSeen: count,
});

const DEVOPS_PROFILE = nullable(obj({
  auto: map(bool),
  reserves: countMap,
  missionFocus: id,
  operationsMode: id,
  converterThrottle: num,
}));

// Top-Level-Felder (src/store/gameState.js defaultState, ohne stockMarket/cache)
const SCHEMA = obj({
  version: int,
  resources: countMap,
  buildings: countMap,
  techs: idList,
  projects: idList,
  artifacts: idList,
  colonies: arr(obj({
    id,
    name: str(100),
    world: id,
    focus: id,
    level: count,
    stability: num,
  }), 100),
  expeditions: arr(obj({
    id,
    missionId: id,
    name: str(100),
    start: count,
    end: count,
    powerUsed: num,
  }), 100),
  achievements: idList,
  prestigeMilestones: idList,
  questIndex: count,
  chronicle: count,
  chronicleUpgrades: numMap,
  doctrine: nullable(id),
  operationsMode: id,
  activeProtocol: nullable(id),
  activeProtocolEndsAt: num,
  protocolCooldowns: numMap,
  converterThrottle: num,
  buyAmount: oneOf(count, literal('max')),
  auto: map(bool),
  stats: STATS,
  daily: obj({
    lastClaimDay: num,
    streak: count,
    bestStreak: count,
    claimsTotal: count,
    ticketsDay: num,
    tickets: arr(obj({ id, target: count, base: num, done: bool }), 50),
    rerolls: count,
    allDoneDay: num,
    ticketsDone: count,
  }),
  coffee: obj({ beans: count, nextBeanAt: count, used: count }),
  boost: nullable(obj({ name: str(100), effects, endsAt: count })),
  boostQueue: arr(obj({ name: str(100), effects, duration: count }), BOOST_QUEUE_MAX),
  challenge: nullable(challengeId),
  challengesDone: idList,
  roadmap: obj({
    chapter: count,
    reachedAt: arr(nullable(num), 100),
    seen: count,
    startXp: count,
    previews: arr(count, 100),
  }),
  mandates: obj({
    active: nullable(id),
    levels: countMap,
    progress: map(map(bool)),
    sprintGoals: countMap,
    budget: map(countMap),
    seen: count,
    last: nullable(id),
  }),
  mail: obj({
    inbox: arr(obj({ id, at: count, read: bool, choice: nullable(count) }), 500),
    initialized: bool,
  }),
  community: obj({
    contributor: bool,
    projectsDone: count,
    packagesTotal: count,
    badges: count,
    claimed: idList,
    pending: arr(obj({ requestId: id, projectId: count, type: id, at: count, cost: resourceCost }), 50),
  }),
  weekly: obj({ week: str(10, /^(\d{4}-\d{2}-\d{2})?$/), sprintBest: count, attempts: count, labSlots: count }),
  devops: obj({
    target: nullable(obj({ kind: id, id })),
    reserves: countMap,
    missionFocus: id,
    profile: count,
    profiles: arr(DEVOPS_PROFILE, 2),
  }),
  lab: obj({
    running: arr(obj({ id, startedAt: count, endsAt: count, hours: count }), 20),
    done: idList,
    levels: countMap,
    queued: arr(obj({ id, queuedAt: count, cost: resourceCost }), 20),
  }),
  coding: obj({
    run: count,
    tasks: map(id, /^\d{1,3}$/),
    repeat: map(bool, /^\d{1,3}$/),
    solved: arr(count, 100),
    solvedEver: countMap,
    seenRun: count,
  }),
  // Laufendes Event (Zufall, Bug, Cyber-Event-Folge, Entscheidung)
  event: nullable(obj({ name: str(100), desc: str(300), duration: count, effects })),
  eventEnds: num,
  nextEventAt: num,
  lastEventAt: num,
  asteroidActive: bool,
  nextAsteroidAt: num,
  cyberEvent: nullable(obj({
    id,
    name: str(100),
    desc: str(300),
    type: id,
    color: id,
    icon: str(16),
    clicksRequired: nullable(count),
    clicksDone: count,
    startedAt: count,
    endsAt: count,
  })),
  nextCyberEventAt: num,
  decision: nullable(obj({ id, startedAt: count, endsAt: count })),
  nextDecisionAt: num,
  lastDecisionId: nullable(id),
  stocks: countMap,
  mainframeSlots: count,
  equippedChips: idList,
  ownedChips: idList,
  log: arr(obj({ text, time: count }), 500),
  selectedTab: id,
});

// Kompatibilität: Top-Level-Felder als Objekt (Schlüssel = bekannte Felder)
const TOP_LEVEL = SCHEMA.fields;
const STATS_NUMBERS = Object.freeze(Object.entries(STATS.fields).filter(([, s]) => s.kind === 'number').map(([k]) => k));

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

// 1. Struktur rekursiv prüfen (iterativ, damit tiefe Eingaben keinen Stack-Overflow auslösen)
function checkStructure(root) {
  const stack = [{ value: root, depth: 0, path: 'save' }];
  let nodes = 0;
  while (stack.length) {
    const { value, depth, path } = stack.pop();
    if (++nodes > LIMITS.maxNodes) return 'Spielstand zu komplex.';
    if (depth > LIMITS.maxDepth) return `Spielstand zu tief verschachtelt (${path}).`;
    if (value === null || typeof value === 'boolean') continue;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return `Ungültige Zahl in ${path}.`;
      continue;
    }
    if (typeof value === 'string') {
      if (value.length > LIMITS.maxStringLength) return `Text zu lang in ${path}.`;
      continue;
    }
    if (Array.isArray(value)) {
      if (value.length > LIMITS.maxArrayLength) return `Liste zu lang in ${path}.`;
      for (let i = 0; i < value.length; i++) stack.push({ value: value[i], depth: depth + 1, path: `${path}[${i}]` });
      continue;
    }
    if (isPlainObject(value)) {
      for (const key of Object.keys(value)) {
        if (FORBIDDEN_KEYS.has(key)) return `Unzulässiger Schlüssel in ${path}.`;
        if (key.length > LIMITS.maxKeyLength) return `Schlüssel zu lang in ${path}.`;
        stack.push({ value: value[key], depth: depth + 1, path: `${path}.${key}` });
      }
      continue;
    }
    return `Ungültiger Wert in ${path}.`;
  }
  return null;
}

// 2. Gegen das Schema prüfen: Fehlermeldung oder null
function checkSchema(schema, value, path) {
  if (value === null && schema.nullable) return null;
  switch (schema.kind) {
    case 'number':
      if (value === null) return null;
      if (!isNumber(value) || (schema.min !== undefined && value < schema.min)) return `Ungültiger Wert: ${path}`;
      return null;
    case 'int':
      return Number.isSafeInteger(value) && value >= (schema.min ?? -Infinity) ? null : `Ungültiger Wert: ${path}`;
    case 'bool':
      return typeof value === 'boolean' ? null : `Ungültiger Wert: ${path}`;
    case 'string':
      if (typeof value !== 'string' || value.length > schema.max) return `Ungültiger Wert: ${path}`;
      if (schema.pattern && !schema.pattern.test(value)) return `Ungültige ID in ${path}.`;
      return null;
    case 'literal':
      return schema.values.includes(value) ? null : `Ungültiger Wert: ${path}`;
    case 'oneOf':
      return schema.options.some((s) => checkSchema(s, value, path) === null) ? null : `Ungültiger Wert: ${path}`;
    case 'array': {
      if (!Array.isArray(value)) return `Ungültige Struktur: ${path}`;
      if (value.length > schema.max) return `Liste zu lang in ${path}.`;
      for (let i = 0; i < value.length; i++) {
        const err = checkSchema(schema.items, value[i], `${path}[${i}]`);
        if (err) return err;
      }
      return null;
    }
    case 'object': {
      if (!isPlainObject(value)) return `Ungültige Struktur: ${path}`;
      for (const [key, sub] of Object.entries(schema.fields)) {
        if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) continue;
        const err = checkSchema(sub, value[key], `${path}.${key}`);
        if (err) return err;
      }
      return null;
    }
    case 'map': {
      if (!isPlainObject(value)) return `Ungültige Struktur: ${path}`;
      for (const [key, v] of Object.entries(value)) {
        if (schema.keyPattern && !schema.keyPattern.test(key)) return `Ungültiger Schlüssel in ${path}.`;
        const err = checkSchema(schema.values, v, `${path}.${key}`);
        if (err) return err;
      }
      return null;
    }
    default:
      return `Unbekannter Typ für ${path}`;
  }
}

// Verständlichere Meldungen für häufige Fälle (bisherige API-Texte)
function friendlyError(err) {
  if (err.startsWith('Ungültiger Wert: save.resources.')) return `Ungültiger Ressourcenwert: ${err.split('.').pop()}`;
  if (err === 'Ungültiger Wert: save.stats.lifetime') return 'Ungültige Spielzeit.';
  if (err === 'Ungültiger Wert: save.stats.prestigeCount') return 'Ungültiger Prestige-Wert.';
  if (err === 'Ungültiger Wert: save.stats.xpEarned') return 'Ungültige XP.';
  if (err.startsWith('Ungültiger Wert: save.stats.total.')) return 'Ungültiger Gesamtwert.';
  return err.replace(/save\./g, '');
}

function validateSave(data) {
  if (!isPlainObject(data)) return 'Ungültige Save-Struktur.';
  const structureError = checkStructure(data);
  if (structureError) return structureError;
  const schemaError = checkSchema(SCHEMA, data, 'save');
  if (schemaError) return friendlyError(schemaError);
  const prestige = data.stats?.prestigeCount;
  if (isNumber(prestige) && prestige > LIMITS.maxPrestige) return 'Ungültiger Prestige-Wert.';
  return null;
}

// 3. Bereinigte Kopie (Aufruf nach erfolgreicher validateSave): nur bekannte Felder auf jeder Ebene, null in
// Zahlenfeldern → 0 (außer nullable)
function sanitizeValue(schema, value) {
  if (value === null && schema.nullable) return null;
  switch (schema.kind) {
    case 'number': return value === null ? 0 : value;
    case 'array': return value.map((v) => sanitizeValue(schema.items, v));
    case 'map': {
      const out = {};
      for (const [key, v] of Object.entries(value)) out[key] = sanitizeValue(schema.values, v);
      return out;
    }
    case 'object': {
      const out = {};
      for (const [key, sub] of Object.entries(schema.fields)) {
        if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) continue;
        out[key] = sanitizeValue(sub, value[key]);
      }
      return out;
    }
    default: return value;
  }
}

function sanitizeSave(data) {
  return sanitizeValue(SCHEMA, data);
}

module.exports = { validateSave, sanitizeSave, SCHEMA, TOP_LEVEL, STATS_NUMBERS, LIMITS, ID_PATTERN };
