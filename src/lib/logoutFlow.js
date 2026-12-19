// Abmelden mit Cloud-Sicherung (Fix-Welle 2, Fund 2).
//
// Früher wurde der lokale Spielstand beim Logout immer gelöscht – auch wenn der Server den letzten Save abgelehnt
// hatte (Cooldown, Validierung, Netz). Jetzt gilt:
//   - Sync klappt: Token serverseitig widerrufen, lokal abmelden, lokalen Stand entfernen, neu laden (wie bisher).
//   - Sync schlägt fehl: Nutzer informieren. "Angemeldet bleiben" bricht ab; "Abmelden, lokal behalten" widerruft das
//     Token, meldet ab und lädt neu, OHNE den lokalen Stand zu löschen. Eine Markierung merkt sich, für welchen
//     Account noch ein nicht hochgeladener Stand auf dem Gerät liegt; beim nächsten Login dieses Accounts fragt das
//     Spiel, ob der lokale Stand hochgeladen oder der Cloud-Stand geladen werden soll.
//
// Alle Seiteneffekte kommen als Abhängigkeiten herein, damit der Ablauf ohne Browser testbar ist.

export const PENDING_BACKUP_KEY = 'codetycoon_unsynced_backup';

function storage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function markLocalBackupPending(username) {
  try { storage()?.setItem(PENDING_BACKUP_KEY, JSON.stringify({ username: String(username || ''), at: Date.now() })); } catch { /* voll/gesperrt */ }
}

// true, wenn für genau diesen Account ein nicht hochgeladener Stand auf dem Gerät liegt
export function hasPendingLocalBackup(username) {
  try {
    const raw = storage()?.getItem(PENDING_BACKUP_KEY);
    if (!raw) return false;
    const entry = JSON.parse(raw);
    return Boolean(entry && entry.username && entry.username === username);
  } catch {
    return false;
  }
}

export function clearLocalBackupPending() {
  try { storage()?.removeItem(PENDING_BACKUP_KEY); } catch { /* egal */ }
}

/**
 * @param {object} deps
 * @param {() => Promise<unknown>} deps.syncCloud           letzter Cloud-Save (wirft bei Ablehnung/Netzfehler)
 * @param {(err: Error) => Promise<string>} deps.askOnSyncFailure  'keep' = abmelden und lokal behalten, sonst Abbruch
 * @param {() => Promise<unknown>} deps.revokeSession       POST /auth/logout (best effort)
 * @param {() => void} deps.logoutLocal                     Token/Account lokal entfernen
 * @param {() => void} deps.wipeLocalSaveAndReload          lokalen Stand löschen und neu laden
 * @param {() => void} deps.keepLocalSaveAndReload          lokalen Stand sichern und neu laden
 * @param {string} [deps.username]
 * @returns {Promise<{ outcome: 'logged-out' | 'logged-out-kept-local' | 'cancelled', error?: Error }>}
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
    markLocalBackupPending(deps.username);
    await Promise.resolve(deps.revokeSession()).catch(() => {});
    deps.logoutLocal();
    deps.keepLocalSaveAndReload();
    return { outcome: 'logged-out-kept-local', error: syncError };
  }

  clearLocalBackupPending();
  await Promise.resolve(deps.revokeSession()).catch(() => {});
  deps.logoutLocal();
  deps.wipeLocalSaveAndReload();
  return { outcome: 'logged-out' };
}
