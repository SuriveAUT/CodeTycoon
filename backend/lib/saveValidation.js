// Serverseitige Prüfung eines Spielstands vor dem Speichern (CT-N1, CT-N9).
//
// Der Spielstand kommt vollständig vom Client. Er wird später im Admin-Editor, im Profil und in der Rangliste
// angezeigt – daher gilt:
//   1. Struktur: nur JSON-Objekte/-Arrays/-Werte, begrenzte Tiefe, Knotenzahl, String- und Schlüssellänge,
//      keine Prototyp-Schlüssel (__proto__, constructor, prototype), nur endliche Zahlen.
//   2. Top-Level-Allowlist: unbekannte Felder werden verworfen (sanitizeSave), nicht gespeichert.
//   3. Typen der bekannten Felder: Zahlenfelder sind endliche Zahlen ≥ 0, ID-Listen sind Arrays kurzer IDs,
//      Objektfelder sind Objekte usw.
// validateSave(data) liefert eine Fehlermeldung oder null; sanitizeSave(data) liefert eine bereinigte Kopie.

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

// Top-Level-Felder des Spielstands (src/store/gameState.js defaultState, ohne stockMarket/cache) mit Typ.
//   count     endliche Zahl ≥ 0         number         endliche Zahl
//   int       ganze Zahl ≥ 0            string         kurzer String
//   bool      true/false                stringOrNull   String oder null
//   object    Objekt                    objectOrNull   Objekt oder null
//   array     Array                     idList         Array von IDs
//   countMap  Objekt mit Zahlen ≥ 0     numMap         Objekt mit endlichen Zahlen
//   any       beliebiger JSON-Wert (nur Strukturprüfung)
// Zahlen dürfen null sein (JSON.stringify macht aus NaN null); sanitizeSave setzt sie auf 0.
const TOP_LEVEL = Object.freeze({
  version: 'int',
  resources: 'countMap',
  buildings: 'countMap',
  techs: 'idList',
  projects: 'idList',
  artifacts: 'idList',
  colonies: 'array',
  expeditions: 'array',
  achievements: 'idList',
  prestigeMilestones: 'idList',
  questIndex: 'count',
  chronicle: 'count',
  chronicleUpgrades: 'numMap',
  doctrine: 'stringOrNull',
  operationsMode: 'string',
  activeProtocol: 'stringOrNull',
  activeProtocolEndsAt: 'number',
  protocolCooldowns: 'numMap',
  converterThrottle: 'number',
  buyAmount: 'any',
  auto: 'object',
  stats: 'object',
  daily: 'object',
  coffee: 'object',
  boost: 'objectOrNull',
  boostQueue: 'array',
  challenge: 'objectOrNull',
  challengesDone: 'idList',
  roadmap: 'object',
  mandates: 'object',
  mail: 'object',
  community: 'object',
  weekly: 'object',
  devops: 'object',
  lab: 'object',
  coding: 'object',
  event: 'any',
  eventEnds: 'number',
  nextEventAt: 'number',
  lastEventAt: 'number',
  asteroidActive: 'bool',
  nextAsteroidAt: 'number',
  cyberEvent: 'any',
  nextCyberEventAt: 'number',
  decision: 'objectOrNull',
  nextDecisionAt: 'number',
  lastDecisionId: 'stringOrNull',
  stocks: 'countMap',
  mainframeSlots: 'count',
  equippedChips: 'idList',
  ownedChips: 'idList',
  log: 'array',
  selectedTab: 'string',
});

// Zahlenfelder in stats, die angezeigt oder ausgewertet werden (Admin-Editor, Profil, Rangliste, Anti-Cheat)
const STATS_NUMBERS = Object.freeze([
  'lifetime', 'projectsBuilt', 'expeditionsDone', 'prestigeCount', 'manualClicks', 'protocolsUsed', 'questsDone',
  'decisionsMade', 'fleetXP', 'fleetLevel', 'hiresTotal', 'techsLearned', 'bugsFixed', 'stockTrades', 'sprintsDone',
  'xpEarned', 'bestRunScrap', 'longAbsences', 'labHours', 'treeDone', 'treeDoneRun', 'runStartedAt', 'lastSave',
  'firstSeen',
]);
const STATS_NUM_MAPS = Object.freeze(['total', 'totalAtLastPrestige', 'max']);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const isNonNegNumber = (v) => isNumber(v) && v >= 0;
// null steht für ein verlorenes NaN des Clients – zulassen, sanitizeSave macht 0 daraus
const numOk = (v, nonNeg) => v === null || (nonNeg ? isNonNegNumber(v) : isNumber(v));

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

function checkNumMap(obj, path, nonNeg = true) {
  for (const [k, v] of Object.entries(obj)) {
    if (!numOk(v, nonNeg)) return `Ungültiger Wert: ${path}.${k}`;
  }
  return null;
}

function checkIdList(arr, path) {
  for (const id of arr) {
    if (typeof id !== 'string' || id.length === 0 || id.length > LIMITS.maxIdLength || !ID_PATTERN.test(id)) {
      return `Ungültige ID in ${path}.`;
    }
  }
  return null;
}

function checkType(type, value, path) {
  switch (type) {
    case 'any': return null;
    case 'number': return numOk(value, false) ? null : `Ungültiger Wert: ${path}`;
    case 'count': return numOk(value, true) ? null : `Ungültiger Wert: ${path}`;
    case 'int': return Number.isSafeInteger(value) && value >= 0 ? null : `Ungültiger Wert: ${path}`;
    case 'bool': return typeof value === 'boolean' ? null : `Ungültiger Wert: ${path}`;
    case 'string': return typeof value === 'string' && value.length <= 100 ? null : `Ungültiger Wert: ${path}`;
    case 'stringOrNull': return value === null || (typeof value === 'string' && value.length <= 100) ? null : `Ungültiger Wert: ${path}`;
    case 'object': return isPlainObject(value) ? null : `Ungültige Struktur: ${path}`;
    case 'objectOrNull': return value === null || isPlainObject(value) ? null : `Ungültige Struktur: ${path}`;
    case 'array': return Array.isArray(value) ? null : `Ungültige Struktur: ${path}`;
    case 'idList': return Array.isArray(value) ? checkIdList(value, path) : `Ungültige Struktur: ${path}`;
    case 'numMap': return isPlainObject(value) ? checkNumMap(value, path, false) : `Ungültige Struktur: ${path}`;
    case 'countMap': return isPlainObject(value) ? checkNumMap(value, path, true) : `Ungültige Struktur: ${path}`;
    default: return `Unbekannter Typ für ${path}`;
  }
}

function validateSave(data) {
  if (!isPlainObject(data)) return 'Ungültige Save-Struktur.';
  const structureError = checkStructure(data);
  if (structureError) return structureError;

  for (const [key, type] of Object.entries(TOP_LEVEL)) {
    if (data[key] === undefined) continue;
    const err = checkType(type, data[key], key);
    if (err) {
      if (key === 'resources') return `Ungültiger Ressourcenwert: ${err.split('.').pop()}`;
      return err;
    }
  }

  const stats = data.stats;
  if (stats !== undefined) {
    for (const f of STATS_NUMBERS) {
      if (stats[f] === undefined) continue;
      if (!numOk(stats[f], true)) {
        if (f === 'lifetime') return 'Ungültige Spielzeit.';
        if (f === 'prestigeCount') return 'Ungültiger Prestige-Wert.';
        if (f === 'xpEarned') return 'Ungültige XP.';
        return `Ungültiger Wert: stats.${f}`;
      }
    }
    if (stats.prestigeCount !== undefined && stats.prestigeCount > LIMITS.maxPrestige) return 'Ungültiger Prestige-Wert.';
    for (const f of STATS_NUM_MAPS) {
      if (stats[f] === undefined) continue;
      if (!isPlainObject(stats[f])) return `Ungültige Struktur: stats.${f}`;
      const err = checkNumMap(stats[f], `stats.${f}`);
      if (err) return f === 'total' ? 'Ungültiger Gesamtwert.' : err;
    }
    if (stats.releasedEver !== undefined) {
      const err = checkType('idList', stats.releasedEver, 'stats.releasedEver');
      if (err) return err;
    }
  }
  return null;
}

const NUMERIC_TYPES = new Set(['number', 'count', 'int']);
const MAP_TYPES = new Set(['numMap', 'countMap']);
const zeroNulls = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, v === null ? 0 : v]));

// Bereinigte Kopie (Aufruf nach erfolgreicher validateSave): nur bekannte Top-Level-Felder, null in Zahlenfeldern → 0
function sanitizeSave(data) {
  const out = {};
  for (const [key, type] of Object.entries(TOP_LEVEL)) {
    if (!Object.prototype.hasOwnProperty.call(data, key) || data[key] === undefined) continue;
    let value = data[key];
    if (NUMERIC_TYPES.has(type) && value === null) value = 0;
    else if (MAP_TYPES.has(type)) value = zeroNulls(value);
    out[key] = value;
  }
  if (isPlainObject(out.stats)) {
    const stats = { ...out.stats };
    for (const f of STATS_NUMBERS) if (stats[f] === null) stats[f] = 0;
    for (const f of STATS_NUM_MAPS) if (isPlainObject(stats[f])) stats[f] = zeroNulls(stats[f]);
    out.stats = stats;
  }
  return out;
}

module.exports = { validateSave, sanitizeSave, TOP_LEVEL, STATS_NUMBERS, LIMITS };
