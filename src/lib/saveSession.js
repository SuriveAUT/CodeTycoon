// Speicher-Sitzung eines Seitenaufrufs (Fix-Welle 4, Vereinfachung A; Fix-Welle 6: Server-Revision).
//
// Die Identität steht beim Laden der Seite fest (Konto aus dem Token oder Gast) und ändert sich bis zum nächsten
// Reload nicht. Login und Logout laden die Seite neu; so schreibt der Autosave – auch aus `visibilitychange` oder
// `beforeunload` – immer nur den Stand dieser Identität in ihren eigenen Schlüssel.
//
// Cloud-Upload ist nur freigegeben, wenn in diesem Seitenaufruf der Cloud-Stand erfolgreich geladen wurde, die
// Konto-ID der Antwort zur Identität passt und das aktuelle Token noch zu derselben Konto-ID gehört.
//
// Fix-Welle 6 (Compare-and-Swap): Der Server nimmt einen Save nur an, wenn `baseRevision` seiner aktuellen Revision
// entspricht. Die Sitzung merkt sich pro Identität die letzte bestätigte Revision (Slot-Metadaten) und sendet sie mit.
// Antwortet der Server mit 409, wird nie automatisch überschrieben: die Sitzung geht in den Konfliktzustand, meldet
// ihn (`setConflictHandler`) und lädt nichts mehr hoch, bis der Spieler entscheidet (`takeCloud` / `keepLocal`).
//
// Uploads laufen nacheinander (eine Kette). Zwei Arten:
//   - `upload` / `maybeUpload`: der aktuelle Spielstand (Autosave, Jetzt speichern, Logout). Wartende werden zum
//     neuesten zusammengefasst, ein unveränderter Stand wird nicht erneut geschickt.
//   - `uploadExplicit`: genau dieser Snapshot (Import, Übernahme, „Behalten“). Nie ersetzt oder zusammengefasst; gilt
//     erst als erfolgreich, wenn der Server genau ihn mit einer neuen Revision bestätigt. Solange einer wartet, nimmt
//     die Sitzung keinen Upload des aktuellen Stands an (der wäre älter als der explizite).
// Jede Antwort zählt nur, wenn das Token, mit dem gesendet wurde, noch aktiv ist, der Tab die Sperre hält und die
// Sitzung nicht beendet wurde (`dispose`). Sonst wird sie verworfen – ohne Revision, Metadaten oder Übernahme.

import {
  normalizeUserId, slotForUser, slotKey, readSlot, writeSlot, readSlotMeta, markCloudReconciled, markCloudRevision,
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

const isRevision = (v) => Number.isSafeInteger(v) && v >= 0;

/**
 * @param {object} opts
 * @param {object} opts.api        AstraforgeAPI (token, isLoggedIn, currentUserId, loadGame, saveGame, logout)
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
  let disposed = false;
  let base = null;            // Cloud-Revision, auf der der lokale Stand aufbaut
  let conflict = null;        // { revision, cloud, corrupt } nach einem 409
  let conflictHandler = null;
  let lastUpload = 0;         // letzter Start eines Hintergrund-Uploads (30-s-Takt)
  let lastSentAt = -Infinity; // letzter bestätigter Upload (Server-Mindestabstand)
  let lastSentRaw = null;
  let chain = Promise.resolve();
  let syncInflight = null;    // laufender Upload des aktuellen Stands { raw }
  let syncQueued = null;      // wartender Upload des aktuellen Stands { raw, snapshot, promise }
  let explicitPending = 0;

  function tokenMatches() {
    return Boolean(userId) && api.isLoggedIn() && normalizeUserId(api.currentUserId()) === userId;
  }
  // Antwort auf eine Anfrage mit `sentToken` darf noch verarbeitet werden: dasselbe Token, Tab aktiv, nicht abgebaut
  function responseValid(sentToken) {
    return !disposed && isActive() && Boolean(sentToken) && api.token === sentToken;
  }
  const staleError = () => new CloudSyncError('Antwort verworfen: Sitzung, Token oder Tab haben sich inzwischen geändert.', 'stale-response');

  function uploadBlocker() {
    if (disposed) return new CloudSyncError('Diese Spielsitzung ist beendet.', 'disposed');
    if (!isActive()) return new CloudSyncError('CodeTycoon ist in einem anderen Tab aktiv – hier wird nichts hochgeladen.', 'inactive-tab');
    if (!userId) return new CloudSyncError('Als Gast wird nichts in die Cloud geladen.', 'guest');
    if (!api.isLoggedIn()) return new CloudSyncError('Nicht angemeldet – der Stand wurde nicht hochgeladen.', 'no-token');
    if (!tokenMatches()) return new CloudSyncError('Angemeldet ist ein anderes Konto – der Stand wurde nicht hochgeladen.', 'account-mismatch');
    if (!cloudReady || !isRevision(base)) return new CloudSyncError('Der Cloud-Stand wurde in dieser Sitzung noch nicht geladen – Hochladen ist gesperrt.', 'not-loaded');
    if (suspended) return new CloudSyncError('Speichern ist angehalten.', 'suspended');
    if (conflict) return new CloudSyncError('Der Cloud-Stand wurde woanders geändert – bitte zuerst entscheiden, welcher Stand gilt.', 'conflict');
    return null;
  }

  function confirmRevision(revision) {
    base = revision;
    if (!disposed && isActive()) markCloudRevision(slot, revision, now(), storage);
  }

  function notifyConflict() {
    if (conflict && conflictHandler && !disposed) {
      try { conflictHandler(conflict); } catch (err) { console.warn('Konflikt-Handler', err); }
    }
  }

  async function loadVerified() {
    if (!tokenMatches()) return { ok: false, outcome: userId ? 'session-ended' : 'guest' };
    const sentToken = api.token;
    let res;
    try {
      res = await api.loadGame();
    } catch (error) {
      if (!responseValid(sentToken)) return { ok: false, outcome: 'stale' };
      return { ok: false, outcome: 'load-failed', error };
    }
    if (!responseValid(sentToken)) return { ok: false, outcome: 'stale' };
    const accountId = normalizeUserId(res?.account?.id);
    if (accountId !== userId || !tokenMatches()) {
      return { ok: false, outcome: 'account-mismatch', error: new CloudSyncError('Der Server meldet ein anderes Konto als dieses Spiel.', 'account-mismatch') };
    }
    if (!isRevision(res?.revision)) {
      return { ok: false, outcome: 'load-failed', error: new CloudSyncError('Der Server liefert keine Revision des Spielstands.', 'no-revision') };
    }
    return { ok: true, res };
  }

  // Ein Upload mit baseRevision. Erfolg nur mit genau der nächsten Revision. Der Server-Mindestabstand gilt pro
  // Konto – hat gerade ein anderes Gerät gespeichert, kommt 429: dann bis zu zweimal nach dem Abstand wiederholen.
  async function send(snapshot) {
    const gap = SERVER_SAVE_GAP_MS - (now() - lastSentAt);
    if (gap > 0) await wait(gap);
    for (let attempt = 0; ; attempt++) {
      try {
        return await sendOnce(snapshot);
      } catch (err) {
        if (err?.status !== 429 || attempt >= 2) throw err;
        await wait(SERVER_SAVE_GAP_MS);
      }
    }
  }

  async function sendOnce(snapshot) {
    const blocker = uploadBlocker();
    if (blocker) throw blocker;
    const sentToken = api.token;
    const baseRevision = base;
    let res;
    try {
      res = await api.saveGame(snapshot, baseRevision);
    } catch (err) {
      // Nur der Konflikt verändert den Zustand – und nur mit noch gültigem Token; andere Fehler unverändert weiter
      if (err?.status === 409 && err?.data?.code === 'revision-conflict' && isRevision(err.data.revision)) {
        if (!responseValid(sentToken)) throw staleError();
        conflict = { revision: err.data.revision, cloud: err.data.gameData ?? null, corrupt: Boolean(err.data.corrupt) };
        notifyConflict();
        throw new CloudSyncError('Der Cloud-Stand wurde inzwischen woanders geändert – nichts überschrieben.', 'conflict');
      }
      if (err?.status === 429 && !responseValid(sentToken)) throw staleError();
      throw err;
    }
    if (!responseValid(sentToken)) throw staleError();
    if (!tokenMatches()) throw new CloudSyncError('Der Server meldet ein anderes Konto als dieses Spiel.', 'account-mismatch');
    if (res?.revision !== baseRevision + 1) {
      throw new CloudSyncError('Der Server hat den Stand nicht mit einer neuen Revision bestätigt.', 'no-revision');
    }
    lastSentAt = now();
    confirmRevision(res.revision);
    return { revision: res.revision };
  }

  function enqueue(task) {
    const promise = chain.then(task);
    chain = promise.catch(() => {});
    return promise;
  }

  // Aktueller Spielstand: wartende zusammenfassen, gleichen Stand nicht doppelt schicken
  function sync(snapshot) {
    const blocker = uploadBlocker();
    if (blocker) return Promise.reject(blocker);
    if (explicitPending > 0) {
      return Promise.reject(new CloudSyncError('Ein Import oder eine Übernahme wird gerade hochgeladen – bitte gleich noch einmal.', 'explicit-pending'));
    }
    const raw = JSON.stringify(snapshot);
    if (syncQueued) { syncQueued.raw = raw; syncQueued.snapshot = snapshot; return syncQueued.promise; }
    if (syncInflight && syncInflight.raw === raw) return syncInflight.promise;
    const entry = { raw, snapshot };
    entry.promise = enqueue(async () => {
      if (syncQueued === entry) syncQueued = null;
      if (entry.raw === lastSentRaw) return { unchanged: true };
      syncInflight = entry;
      try {
        const result = await send(entry.snapshot);
        lastSentRaw = entry.raw;
        return result;
      } finally {
        if (syncInflight === entry) syncInflight = null;
      }
    });
    syncQueued = entry;
    return entry.promise;
  }

  // Genau dieser Snapshot (Import, Übernahme, „Behalten“)
  function uploadExplicit(snapshot) {
    const blocker = uploadBlocker();
    if (blocker) return Promise.reject(blocker);
    const frozen = JSON.parse(JSON.stringify(snapshot));
    explicitPending++;
    return enqueue(async () => {
      const result = await send(frozen);
      lastSentRaw = null;
      return result;
    }).finally(() => { explicitPending--; });
  }

  return {
    userId,
    slot,
    key: slotKey(slot),

    readLocal() { return readSlot(slot, storage); },

    // Schreibt den Stand dieser Identität. false, wenn der Speicher voll/gesperrt ist oder Speichern angehalten wurde.
    writeLocal(snapshot) {
      if (suspended || disposed || !isActive()) return false;
      return writeSlot(slot, snapshot, storage);
    },

    // Vor einem Reload, der den Stand bewusst verwirft (Alles löschen): kein Speichern mehr in diesem Seitenaufruf
    suspend() { suspended = true; },
    isSuspended() { return suspended || disposed || !isActive(); },
    // App abgebaut (Tab hat die Sperre verloren): keine Antwort mehr verarbeiten, nichts mehr schreiben
    dispose() { disposed = true; },

    isCloudReady() { return cloudReady && tokenMatches(); },
    canUpload() { return uploadBlocker() === null; },
    // Konto-Identität, deren Token weg ist (401, Logout in anderem Tab): lokal weiter speichern, nichts hochladen
    sessionEnded() { return Boolean(userId) && !tokenMatches(); },
    revision() { return base; },

    setConflictHandler(fn) { conflictHandler = typeof fn === 'function' ? fn : null; },
    conflict() { return conflict; },

    /**
     * Konflikt: Cloud-Stand übernehmen. `apply(save, { force: true })` muss true liefern.
     * @returns {Promise<boolean>}
     */
    async takeCloud(apply) {
      const c = conflict;
      if (!c || !c.cloud) return false;
      const ok = Boolean(await apply(c.cloud, { force: true }));
      if (!ok || disposed || !isActive() || conflict !== c) return false;
      conflict = null;
      lastSentRaw = null;
      confirmRevision(c.revision);
      return true;
    },

    // Konflikt: diesen Stand behalten – mit der aktuellen Cloud-Revision erneut senden (explizit)
    keepLocal(snapshot) {
      const c = conflict;
      if (!c) return Promise.reject(new CloudSyncError('Es gibt keinen offenen Konflikt.', 'no-conflict'));
      conflict = null;
      base = c.revision;
      return uploadExplicit(snapshot).catch((err) => {
        // Gesperrt (z. B. anderer Tab) oder Netzfehler: Konflikt bleibt offen, nichts überschrieben
        if (!conflict && err?.code !== 'conflict') conflict = c;
        throw err;
      });
    },

    /**
     * Cloud-Stand laden und abgleichen. `apply(save, { force })` übernimmt einen Stand (true = übernommen).
     * Erster Abgleich in diesem Seitenaufruf, Cloud-Stand vorhanden:
     *   - kein lokaler Stand, nie abgeglichen oder `force`: Cloud übernehmen (ein lokaler Stand wird vorher gesichert)
     *   - bestätigte Revision == Cloud-Revision: der lokale Stand ist die Fortsetzung, er bleibt
     *   - Cloud-Revision weicht ab (anderes Gerät): der neuere Stand gewinnt; bleibt der lokale, baut er weiter auf der
     *     alten Revision auf und der nächste Upload bekommt 409 (Konfliktdialog) statt die Cloud zu überschreiben
     * `fresh` (Alles löschen) übernimmt nichts. Spätere Aufrufe übernehmen nur bei geänderter Revision einen neueren
     * Cloud-Stand (`force`: immer). Lässt sich der lokale Stand nicht sichern, bricht der Abgleich ab ('backup-failed').
     * @returns {Promise<{ outcome: 'guest'|'session-ended'|'load-failed'|'account-mismatch'|'backup-failed'|'stale'|'ready'|'synced', applied?: boolean, cloudEmpty?: boolean, error?: Error, local?: object }>}
     */
    async reconcile(apply, { fresh = false, force = false } = {}) {
      const loaded = await loadVerified();
      if (!loaded.ok) return loaded;
      const cloudRevision = loaded.res.revision;
      // Revisionen steigen nur: eine ältere Antwort (Load lief neben einem Upload) ist überholt
      if (isRevision(base) && cloudRevision < base) return { ok: false, outcome: 'stale' };
      const gameData = loaded.res.gameData;
      const cloudEmpty = !gameData || typeof gameData !== 'object';
      const alive = () => !disposed && isActive();
      let applied = false;

      if (!cloudReady) {
        let nextBase = cloudRevision;
        if (!fresh && !cloudEmpty) {
          const local = readSlot(slot, storage);
          const meta = readSlotMeta(slot, storage);
          // Metadaten vor Fix-Welle 6 kennen keine Revision: ein früher abgeglichener Stand gilt als auf der Cloud
          const known = isRevision(meta.revision) ? meta.revision : (meta.reconciledAt ? cloudRevision : null);
          if (force || !local || known === null) {
            if (local && known !== cloudRevision && !writeAccountBackup(userId, '', local, storage, now())) {
              return {
                ok: false, outcome: 'backup-failed', local,
                error: new CloudSyncError('Der lokale Stand ließ sich vor dem Cloud-Abgleich nicht sichern (Speicher voll) – der Cloud-Stand wurde nicht übernommen.', 'backup-failed'),
              };
            }
            applied = Boolean(await apply(gameData, { force: true }));
          } else if (known !== cloudRevision) {
            applied = Boolean(await apply(gameData, { force: false }));
            if (!applied) nextBase = known;
          }
        }
        if (!alive()) return { ok: false, outcome: 'stale' };
        cloudReady = true;
        if (nextBase === cloudRevision) confirmRevision(cloudRevision);
        else { base = nextBase; markCloudReconciled(slot, now(), storage); }
        return { outcome: 'ready', applied, cloudEmpty };
      }

      if (cloudEmpty || (cloudRevision === base && !force)) return { outcome: 'synced', applied: false, cloudEmpty };
      applied = Boolean(await apply(gameData, { force }));
      if (!alive()) return { ok: false, outcome: 'stale' };
      if (applied) {
        lastSentRaw = null;
        if (conflict && conflict.revision <= cloudRevision) conflict = null;
        confirmRevision(cloudRevision);
      }
      return { outcome: 'synced', applied, cloudEmpty };
    },

    // Aktuellen Stand hochladen (Jetzt speichern, Logout, Tab versteckt). Wirft CloudSyncError, wenn gesperrt.
    upload(snapshot) { return sync(snapshot); },

    // Genau diesen Stand hochladen (Import, Übernahme). Erfolg = Server hat genau ihn bestätigt ({ revision }).
    uploadExplicit,

    // Hintergrund-Upload aus dem Autosave: höchstens alle 30 s, nur wenn freigegeben
    maybeUpload(snapshot, onError) {
      if (now() - lastUpload <= CLOUD_SYNC_INTERVAL_MS) return false;
      if (conflict) { lastUpload = now(); notifyConflict(); return false; }
      if (uploadBlocker() !== null || explicitPending > 0) return false;
      lastUpload = now();
      sync(snapshot).catch(err => { if (onError) onError(err); });
      return true;
    },
  };
}
