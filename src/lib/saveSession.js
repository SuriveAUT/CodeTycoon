// Speicher-Sitzung eines Seitenaufrufs (Fix-Welle 4, Vereinfachung A).
//
// Die Identität steht beim Laden der Seite fest (Konto aus dem Token oder Gast) und ändert sich bis zum nächsten
// Reload nicht. Login und Logout laden die Seite neu; so schreibt der Autosave – auch aus `visibilitychange` oder
// `beforeunload` – immer nur den Stand dieser Identität in ihren eigenen Schlüssel.
//
// Cloud-Upload ist nur freigegeben, wenn in diesem Seitenaufruf der Cloud-Stand erfolgreich geladen wurde, die
// Konto-ID der Antwort zur Identität passt und das aktuelle Token noch zu derselben Konto-ID gehört. Schlägt das
// Laden fehl, bleibt der Upload gesperrt; lokal wird im Kontoschlüssel weiter gespeichert.

import {
  normalizeUserId, slotForUser, slotKey, readSlot, writeSlot, readSlotMeta, markCloudReconciled,
  migrateLegacySaves, writeAccountBackup, defaultStorage,
} from './saveSlots.js';

export const CLOUD_SYNC_INTERVAL_MS = 30000;

export class CloudSyncError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/**
 * @param {object} opts
 * @param {object} opts.api        AstraforgeAPI (isLoggedIn, currentUserId, loadGame, saveGame, logout)
 * @param {Storage} [opts.storage]
 * @param {() => number} [opts.now]
 */
export function createSaveSession({ api, storage = defaultStorage(), now = () => Date.now() }) {
  let userId = api.isLoggedIn() ? normalizeUserId(api.currentUserId()) : null;
  // Token ohne lesbare Konto-ID kann keinem Schlüssel zugeordnet werden: lokal abmelden, als Gast weiter
  if (api.isLoggedIn() && !userId) { try { api.logout(); } catch { /* egal */ } userId = null; }
  const slot = slotForUser(userId);
  migrateLegacySaves({ userId, storage });

  let cloudReady = false;
  let suspended = false;
  let lastUpload = 0;

  function tokenMatches() {
    return Boolean(userId) && api.isLoggedIn() && normalizeUserId(api.currentUserId()) === userId;
  }

  function uploadBlocker() {
    if (!userId) return new CloudSyncError('Als Gast wird nichts in die Cloud geladen.', 'guest');
    if (!api.isLoggedIn()) return new CloudSyncError('Nicht angemeldet – der Stand wurde nicht hochgeladen.', 'no-token');
    if (!tokenMatches()) return new CloudSyncError('Angemeldet ist ein anderes Konto – der Stand wurde nicht hochgeladen.', 'account-mismatch');
    if (!cloudReady) return new CloudSyncError('Der Cloud-Stand wurde in dieser Sitzung noch nicht geladen – Hochladen ist gesperrt.', 'not-loaded');
    if (suspended) return new CloudSyncError('Speichern ist angehalten.', 'suspended');
    return null;
  }

  async function loadVerified() {
    if (!tokenMatches()) return { ok: false, outcome: userId ? 'session-ended' : 'guest' };
    let res;
    try {
      res = await api.loadGame();
    } catch (error) {
      return { ok: false, outcome: 'load-failed', error };
    }
    const accountId = normalizeUserId(res?.account?.id);
    if (accountId !== userId || !tokenMatches()) {
      return { ok: false, outcome: 'account-mismatch', error: new CloudSyncError('Der Server meldet ein anderes Konto als dieses Spiel.', 'account-mismatch') };
    }
    return { ok: true, res };
  }

  return {
    userId,
    slot,
    key: slotKey(slot),

    readLocal() { return readSlot(slot, storage); },

    // Schreibt den Stand dieser Identität. false, wenn der Speicher voll/gesperrt ist oder Speichern angehalten wurde.
    writeLocal(snapshot) {
      if (suspended) return false;
      return writeSlot(slot, snapshot, storage);
    },

    // Vor einem Reload, der den Stand bewusst verwirft (Alles löschen): kein Speichern mehr in diesem Seitenaufruf
    suspend() { suspended = true; },
    isSuspended() { return suspended; },

    isCloudReady() { return cloudReady && tokenMatches(); },
    canUpload() { return uploadBlocker() === null; },
    // Konto-Identität, deren Token weg ist (401, Logout in anderem Tab): lokal weiter speichern, nichts hochladen
    sessionEnded() { return Boolean(userId) && !tokenMatches(); },

    /**
     * Cloud-Stand laden und abgleichen. `apply(save, { force })` übernimmt einen Stand (true = übernommen).
     * Erster Abgleich in diesem Seitenaufruf: ein noch nie abgeglichener Kontoschlüssel (oder keiner) übernimmt den
     * Cloud-Stand immer (ein vorhandener lokaler Stand wird vorher gesichert); sonst gewinnt der neuere Stand.
     * `fresh` (Alles löschen) übernimmt nichts, `force` („Cloud laden“) übernimmt immer.
     * Spätere Aufrufe (anderes Gerät) übernehmen nur einen neueren Cloud-Stand.
     * @returns {Promise<{ outcome: 'guest'|'session-ended'|'load-failed'|'account-mismatch'|'ready'|'synced', applied?: boolean, cloudEmpty?: boolean, error?: Error }>}
     */
    async reconcile(apply, { fresh = false, force = false } = {}) {
      const loaded = await loadVerified();
      if (!loaded.ok) return loaded;
      const gameData = loaded.res?.gameData;
      const cloudEmpty = !gameData || typeof gameData !== 'object';
      let applied = false;
      if (!cloudReady) {
        if (!fresh && !cloudEmpty) {
          const local = readSlot(slot, storage);
          const reconciledBefore = Boolean(readSlotMeta(slot, storage).reconciledAt);
          // Lokaler Kontostand ohne früheren Cloud-Abgleich (Migration, Spielen nach fehlgeschlagenem Load): der
          // Cloud-Stand gewinnt, der lokale wird vorher als Sicherung abgelegt – nichts geht verloren
          if (local && !reconciledBefore) writeAccountBackup(userId, '', local, storage, now());
          applied = Boolean(await apply(gameData, { force: force || !local || !reconciledBefore }));
        }
        markCloudReconciled(slot, now(), storage);
        cloudReady = true;
        return { outcome: 'ready', applied, cloudEmpty };
      }
      if (!cloudEmpty) applied = Boolean(await apply(gameData, { force }));
      return { outcome: 'synced', applied, cloudEmpty };
    },

    // Ausdrücklicher Upload (Jetzt speichern, Logout, Übernahme). Wirft CloudSyncError, wenn er gesperrt ist.
    async upload(snapshot) {
      const blocker = uploadBlocker();
      if (blocker) throw blocker;
      const result = await api.saveGame(snapshot);
      lastUpload = now();
      return result;
    },

    // Hintergrund-Upload aus dem Autosave: höchstens alle 30 s, nur wenn freigegeben
    maybeUpload(snapshot, onError) {
      if (uploadBlocker() !== null || now() - lastUpload <= CLOUD_SYNC_INTERVAL_MS) return false;
      lastUpload = now();
      Promise.resolve().then(() => api.saveGame(snapshot)).catch(err => { if (onError) onError(err); });
      return true;
    },
  };
}
