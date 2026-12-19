// Speicher-Sitzung eines Seitenaufrufs (Fix-Welle 4, Vereinfachung A).
//
// Die Identität steht beim Laden der Seite fest (Konto aus dem Token oder Gast) und ändert sich bis zum nächsten
// Reload nicht. Login und Logout laden die Seite neu; so schreibt der Autosave – auch aus `visibilitychange` oder
// `beforeunload` – immer nur den Stand dieser Identität in ihren eigenen Schlüssel.
//
// Cloud-Upload ist nur freigegeben, wenn in diesem Seitenaufruf der Cloud-Stand erfolgreich geladen wurde, die
// Konto-ID der Antwort zur Identität passt und das aktuelle Token noch zu derselben Konto-ID gehört. Schlägt das
// Laden fehl, bleibt der Upload gesperrt; lokal wird im Kontoschlüssel weiter gespeichert.
//
// Fix-Welle 5: Schreiben und Hochladen nur im aktiven Tab (lib/tabLock.js, `isActive`). Alle Uploads laufen über
// `send` (Single-Flight): nie zwei gleichzeitig, ein gleicher Stand wird nicht doppelt geschickt, ein neuerer wartet
// auf den laufenden und den Server-Mindestabstand.

import {
  normalizeUserId, slotForUser, slotKey, readSlot, writeSlot, readSlotMeta, markCloudReconciled,
  migrateLegacySaves, writeAccountBackup, defaultStorage,
} from './saveSlots.js';

export const CLOUD_SYNC_INTERVAL_MS = 30000;
// Server nimmt höchstens einen Save je 8 s an (backend/routes/game.js)
export const SERVER_SAVE_GAP_MS = 8000;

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
 * @param {() => boolean} opts.isActive   hält dieser Tab die Ein-Tab-Sperre? (ohne: nichts schreiben, nichts hochladen)
 * @param {(ms: number) => Promise<void>} [opts.wait]
 */
export function createSaveSession({ api, storage = defaultStorage(), now = () => Date.now(), isActive, wait = (ms) => new Promise(r => setTimeout(r, ms)) }) {
  if (typeof isActive !== 'function') throw new Error('createSaveSession: isActive fehlt');
  let userId = api.isLoggedIn() ? normalizeUserId(api.currentUserId()) : null;
  // Token ohne lesbare Konto-ID kann keinem Schlüssel zugeordnet werden: lokal abmelden, als Gast weiter
  if (api.isLoggedIn() && !userId) { try { api.logout(); } catch { /* egal */ } userId = null; }
  const slot = slotForUser(userId);
  migrateLegacySaves({ storage });

  let cloudReady = false;
  let suspended = false;
  let lastUpload = 0;        // letzter Start eines Hintergrund-Uploads (30-s-Takt)
  let lastSentAt = -Infinity; // letzter abgeschlossener Upload (Server-Mindestabstand)
  let lastSentRaw = null;
  let inflight = null;        // { raw, promise }
  let queued = null;          // { raw, snapshot, promise }

  function tokenMatches() {
    return Boolean(userId) && api.isLoggedIn() && normalizeUserId(api.currentUserId()) === userId;
  }

  function uploadBlocker() {
    if (!isActive()) return new CloudSyncError('CodeTycoon ist in einem anderen Tab aktiv – hier wird nichts hochgeladen.', 'inactive-tab');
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

  // Einzige Upload-Funktion (Single-Flight)
  function send(snapshot) {
    const blocker = uploadBlocker();
    if (blocker) return Promise.reject(blocker);
    const raw = JSON.stringify(snapshot);
    if (inflight) {
      if (inflight.raw === raw) return inflight.promise;
      if (queued) { queued.raw = raw; queued.snapshot = snapshot; return queued.promise; }
      const entry = { raw, snapshot };
      entry.promise = inflight.promise.catch(() => {}).then(() => {
        queued = null;
        return send(entry.snapshot);
      });
      queued = entry;
      return entry.promise;
    }
    if (raw === lastSentRaw) return Promise.resolve({ unchanged: true });
    const gap = SERVER_SAVE_GAP_MS - (now() - lastSentAt);
    const promise = (gap > 0 ? wait(gap) : Promise.resolve())
      .then(() => { const b = uploadBlocker(); if (b) throw b; return api.saveGame(snapshot); })
      .then((result) => { lastSentRaw = raw; return result; })
      .finally(() => { lastSentAt = now(); inflight = null; });
    inflight = { raw, promise };
    return promise;
  }

  return {
    userId,
    slot,
    key: slotKey(slot),

    readLocal() { return readSlot(slot, storage); },

    // Schreibt den Stand dieser Identität. false, wenn der Speicher voll/gesperrt ist oder Speichern angehalten wurde.
    writeLocal(snapshot) {
      if (suspended || !isActive()) return false;
      return writeSlot(slot, snapshot, storage);
    },

    // Vor einem Reload, der den Stand bewusst verwirft (Alles löschen): kein Speichern mehr in diesem Seitenaufruf
    suspend() { suspended = true; },
    isSuspended() { return suspended || !isActive(); },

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
     * Lässt sich der lokale Stand vor der Übernahme nicht sichern (Speicher voll), bricht der Abgleich ab
     * ('backup-failed' mit `local`): nichts übernommen, Hochladen bleibt gesperrt.
     * @returns {Promise<{ outcome: 'guest'|'session-ended'|'load-failed'|'account-mismatch'|'backup-failed'|'ready'|'synced', applied?: boolean, cloudEmpty?: boolean, error?: Error, local?: object }>}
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
          if (local && !reconciledBefore && !writeAccountBackup(userId, '', local, storage, now())) {
            return {
              ok: false, outcome: 'backup-failed', local,
              error: new CloudSyncError('Der lokale Stand ließ sich vor dem Cloud-Abgleich nicht sichern (Speicher voll) – der Cloud-Stand wurde nicht übernommen.', 'backup-failed'),
            };
          }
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
    upload(snapshot) { return send(snapshot); },

    // Hintergrund-Upload aus dem Autosave: höchstens alle 30 s, nur wenn freigegeben
    maybeUpload(snapshot, onError) {
      if (uploadBlocker() !== null || now() - lastUpload <= CLOUD_SYNC_INTERVAL_MS) return false;
      lastUpload = now();
      send(snapshot).catch(err => { if (onError) onError(err); });
      return true;
    },
  };
}
