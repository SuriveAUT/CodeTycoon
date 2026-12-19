// Abmelden mit Cloud-Sicherung und Konfliktentscheidung beim nächsten Login (Fix-Welle 2 Fund 2, Fix-Welle 3 Funde 1–4).
//
// Logout:
//   - Sync klappt: Token serverseitig widerrufen, lokal abmelden, lokalen Stand entfernen, neu laden.
//   - Sync schlägt fehl: Nutzer informieren. Nur "Abmelden, lokal behalten" (`keep`) meldet ab. Vorher wird der Stand
//     als Sicherung unter der Konto-ID abgelegt (`codetycoon_account_backup:<userId>`) und das Schreiben bestätigt.
//     Erst danach wird der gemeinsame lokale Spielstand geleert – ein anderes Konto auf diesem Gerät kann ihn so
//     weder überschreiben noch hochladen. Lässt sich die Sicherung nicht schreiben (Speicher voll oder gesperrt),
//     bleibt der Spieler angemeldet, es gibt keinen Reload, und das Spiel bietet Export bzw. Download an.
//
// Login / Start (resolveAccountBackup): Liegt für genau dieses Konto eine Sicherung vor, fragt das Spiel. Nur die
// ausdrückliche Wahl `local` lädt die Sicherung und lädt sie hoch; `cloud` verwirft sie; alles andere (Esc, Klick
// aufs Overlay = `cancel`) lässt sie unverändert liegen. Während der Entscheidung ist die Cloud-Synchronisation
// gesperrt (lockCloudSync aus gameState.js), damit der Autosave den Cloud-Stand nicht überschreibt.
//
// Alle Seiteneffekte kommen als Abhängigkeiten herein, damit die Abläufe ohne Browser testbar sind.

export const ACCOUNT_BACKUP_PREFIX = 'codetycoon_account_backup:';
// Markierung aus Fix-Welle 2 (nur Name, ohne Stand) – nie veröffentlicht, wird nur noch aufgeräumt
export const LEGACY_PENDING_KEY = 'codetycoon_unsynced_backup';

function storage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function normalizeUserId(userId) {
  const text = String(userId ?? '').trim();
  return /^[1-9]\d{0,15}$/.test(text) ? text : null;
}

export function accountBackupKey(userId) {
  const id = normalizeUserId(userId);
  if (!id) throw new Error('Konto-ID unbekannt – die Sicherung kann keinem Konto zugeordnet werden.');
  return ACCOUNT_BACKUP_PREFIX + id;
}

// Schreibt die Sicherung und bestätigt sie durch Zurücklesen. Wirft bei vollem/gesperrtem Speicher.
export function writeAccountBackup(userId, username, save) {
  const key = accountBackupKey(userId);
  const st = storage();
  if (!st) throw new Error('Der lokale Speicher ist gesperrt.');
  const raw = JSON.stringify({ userId: normalizeUserId(userId), username: String(username || ''), at: Date.now(), save });
  st.setItem(key, raw);
  if (st.getItem(key) !== raw) throw new Error('Die lokale Sicherung ließ sich nicht bestätigen.');
  try { st.removeItem(LEGACY_PENDING_KEY); } catch { /* egal */ }
}

// Sicherung genau dieses Kontos oder null
export function readAccountBackup(userId) {
  const id = normalizeUserId(userId);
  if (!id) return null;
  try {
    const raw = storage()?.getItem(ACCOUNT_BACKUP_PREFIX + id);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || entry.userId !== id || !entry.save || typeof entry.save !== 'object') return null;
    return entry;
  } catch {
    return null;
  }
}

export function hasAccountBackup(userId) {
  return readAccountBackup(userId) !== null;
}

export function removeAccountBackup(userId) {
  const id = normalizeUserId(userId);
  if (!id) return;
  try { storage()?.removeItem(ACCOUNT_BACKUP_PREFIX + id); } catch { /* egal */ }
}

/**
 * @param {object} deps
 * @param {string|number} deps.userId                       Konto-ID (Schlüssel der Sicherung)
 * @param {string} [deps.username]
 * @param {() => Promise<unknown>} deps.syncCloud           letzter Cloud-Save (wirft bei Ablehnung/Netzfehler)
 * @param {(err: Error) => Promise<string>} deps.askOnSyncFailure  nur 'keep' meldet ab, alles andere bricht ab
 * @param {() => object} deps.snapshot                      aktueller Spielstand
 * @param {(err: Error, save: object) => Promise<unknown>} deps.offerExport  Export/Download anbieten
 * @param {() => Promise<unknown>} deps.revokeSession       POST /auth/logout (best effort)
 * @param {() => void} deps.logoutLocal                     Token/Account lokal entfernen
 * @param {() => void} deps.wipeLocalSaveAndReload          gemeinsamen lokalen Stand löschen und neu laden
 * @returns {Promise<{ outcome: 'logged-out' | 'logged-out-kept-local' | 'cancelled' | 'backup-failed', error?: Error }>}
 */
export async function logoutWithCloudSync(deps) {
  let syncError = null;
  try {
    await deps.syncCloud();
  } catch (err) {
    syncError = err instanceof Error ? err : new Error(String(err));
  }

  if (syncError) {
    const choice = await deps.askOnSyncFailure(syncError);
    if (choice !== 'keep') return { outcome: 'cancelled', error: syncError };
    const save = deps.snapshot();
    try {
      writeAccountBackup(deps.userId, deps.username, save);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      // Nicht abmelden, nicht neu laden: der Stand lebt nur noch im Speicher dieses Tabs
      await Promise.resolve(deps.offerExport(error, save)).catch(() => {});
      return { outcome: 'backup-failed', error };
    }
    await Promise.resolve(deps.revokeSession()).catch(() => {});
    deps.logoutLocal();
    deps.wipeLocalSaveAndReload();
    return { outcome: 'logged-out-kept-local', error: syncError };
  }

  await Promise.resolve(deps.revokeSession()).catch(() => {});
  deps.logoutLocal();
  deps.wipeLocalSaveAndReload();
  return { outcome: 'logged-out' };
}

/**
 * Konflikt zwischen lokaler Sicherung und Cloud-Stand nach Login oder Start auflösen.
 * @param {object} deps
 * @param {string|number} deps.userId
 * @param {() => () => void} deps.lockSync                  sperrt die Cloud-Synchronisation, liefert die Freigabe
 * @param {(entry: object) => Promise<string>} deps.ask     'local' | 'cloud' | sonst (Abbruch)
 * @param {(save: object) => unknown} deps.applyLocal       Sicherung in den Spielstand übernehmen
 * @param {() => Promise<unknown>} deps.uploadLocal         ausdrücklich gewählten Upload ausführen (trotz Sperre)
 * @param {() => unknown} deps.applyCloud                   Cloud-Stand übernehmen
 * @param {() => unknown} [deps.applyDeferred]             bei Abbruch (Standard: applyCloud; beim Start: nichts)
 * @returns {Promise<{ outcome: 'no-backup' | 'uploaded-local' | 'upload-failed' | 'cloud' | 'deferred', error?: Error }>}
 */
export async function resolveAccountBackup(deps) {
  const entry = readAccountBackup(deps.userId);
  if (!entry) {
    await deps.applyCloud();
    return { outcome: 'no-backup' };
  }
  const unlock = deps.lockSync();
  try {
    const choice = await deps.ask(entry);
    if (choice === 'local') {
      await deps.applyLocal(entry.save);
      try {
        await deps.uploadLocal();
      } catch (err) {
        // Sicherung bleibt liegen, bis ein Upload klappt oder der Spieler den Cloud-Stand wählt
        return { outcome: 'upload-failed', error: err instanceof Error ? err : new Error(String(err)) };
      }
      removeAccountBackup(deps.userId);
      return { outcome: 'uploaded-local' };
    }
    if (choice === 'cloud') {
      await deps.applyCloud();
      removeAccountBackup(deps.userId);
      return { outcome: 'cloud' };
    }
    // Abbruch (Esc/Overlay): nichts hochladen, Sicherung behalten, beim nächsten Start erneut fragen
    await (deps.applyDeferred || deps.applyCloud)();
    return { outcome: 'deferred' };
  } finally {
    unlock();
  }
}
