// Einen geladenen Stand übernehmen (Cloud, Import, Übernahme eines lokalen Stands) – Fix-Welle 5, B3/B4.
//
// Reihenfolge ist entscheidend: erst den Store vollständig ersetzen, dann die Abwesenheit seit dem `lastSave` DIESES
// Stands nachrechnen, erst danach speichern (setzt `lastSave` auf jetzt). Umgekehrt ginge die Offline-Zeit verloren.
import { state, setState, replaceState, saveState, snapshotState } from './gameState.js';
import { computeBonuses, estimateRatesSnapshot } from './bonuses.js';
import { simulateOffline } from '../engine/offline.js';

export const MIN_OFFLINE_SEC = 10;

/**
 * Abwesenheit nachholen. Ohne `elapsedSec`: seit `stats.lastSave` (Laden, übernommener Stand).
 * @returns {null | { elapsed: number, sim: number, cap: number, efficiency: number, gains: object }}
 */
export function catchUpOffline(elapsedSec, nowMs = Date.now()) {
  const last = state.stats.lastSave > 0 ? state.stats.lastSave : nowMs;
  const elapsed = elapsedSec ?? Math.max(0, (nowMs - last) / 1000);
  if (!(elapsed >= MIN_OFFLINE_SEC)) return null;
  const result = simulateOffline(elapsed);
  // Mehr als ein Tag weg: zählt für die „Willkommen zurück“-Mail
  if (elapsed >= 86400) setState('stats', 'longAbsences', (state.stats.longAbsences || 0) + 1);
  return { elapsed, ...result };
}

function refreshCache() {
  setState('cache', 'bonuses', computeBonuses());
  setState('cache', 'rates', estimateRatesSnapshot());
}

/**
 * @param {object} save
 * @param {{ force?: boolean, catchUp?: boolean }} [opts]   ohne force nur, wenn `save` neuer ist als der aktuelle
 *   Stand; `catchUp: false` für einen mit prepareLoadedSave schon nachgerechneten Stand
 * @returns {null | { offline: ReturnType<typeof catchUpOffline>, saved: boolean }}  null = nicht übernommen
 */
export function applyLoadedSave(save, { force = false, catchUp = true } = {}) {
  if (!replaceState(save, { force })) return null;
  refreshCache();
  const offline = catchUp ? catchUpOffline() : null;
  const saved = saveState({ cloud: 'off' });
  return { offline, saved };
}

/**
 * Import/Übernahme vorbereiten (Fix-Welle 6): den Stand normalisieren, seine Abwesenheit nachrechnen und `lastSave`
 * auf jetzt setzen – OHNE den laufenden Spielstand zu verändern (er wird danach wiederhergestellt). Hochgeladen und
 * übernommen wird genau dieser Stand (applyLoadedSave mit `catchUp: false`), der Offline-Ertrag geht nicht verloren.
 * @returns {null | { save: object, offline: ReturnType<typeof catchUpOffline> }}
 */
export function prepareLoadedSave(save, nowMs = Date.now()) {
  if (!save || typeof save !== 'object') return null;
  const previous = snapshotState();
  try {
    if (!replaceState(save, { force: true })) return null;
    refreshCache();
    const offline = catchUpOffline(undefined, nowMs);
    setState('stats', 'lastSave', nowMs);
    return { save: snapshotState(), offline };
  } finally {
    replaceState(previous, { force: true });
    refreshCache();
  }
}
