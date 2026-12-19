// Logout und Übernahme lokaler Stände (Fix-Welle 4, Vereinfachung A).
//
// Lokale Stände liegen pro Identität getrennt (lib/saveSlots.js); Logout löscht deshalb nie einen Spielstand. Er
// sichert den Kontostand im Kontoschlüssel, versucht einen letzten Upload und lädt die Seite als Gast neu.
//   - Lokales Speichern schlägt fehl: nicht abmelden (der Stand lebt nur noch in diesem Tab), Export anbieten.
//   - Upload gesperrt oder fehlgeschlagen: fragen. Der Stand bleibt unter dem Konto auf diesem Gerät und wird beim
//     nächsten Login dieses Kontos (nach erfolgreichem Cloud-Load) als neuerer Stand hochgeladen.
//
// Übernahme (Gastfortschritt, alter gemeinsamer Stand, Konto-Sicherung) nur auf ausdrücklichen Klick und nach
// Bestätigung: erst wird der übernommene Stand hochgeladen; nur wenn das klappt, ersetzt er den Kontostand und die
// Quelle wird entfernt. Der bisherige Kontostand wird vorher als Sicherung abgelegt.
//
// Alle Seiteneffekte kommen als Abhängigkeiten herein, damit die Abläufe ohne Browser testbar sind.

function asError(err) { return err instanceof Error ? err : new Error(String(err)); }

/**
 * @param {object} deps
 * @param {() => boolean} deps.saveLocal                     Stand im Kontoschlüssel speichern (true = bestätigt)
 * @param {() => object} deps.snapshot                       aktueller Spielstand (für den Export)
 * @param {() => Promise<unknown>} deps.upload               letzter Cloud-Save (wirft, wenn gesperrt/abgelehnt)
 * @param {(err: Error) => Promise<string>} deps.askOnSyncFailure  nur 'logout' meldet trotzdem ab
 * @param {(err: Error, save: object) => Promise<unknown>} deps.offerExport
 * @param {() => Promise<unknown>} deps.revokeSession        POST /auth/logout (best effort)
 * @param {() => void} deps.logoutLocal                      Token/Account lokal entfernen
 * @param {() => void} deps.reload                           Seite neu laden (danach Gast)
 * @returns {Promise<{ outcome: 'logged-out' | 'logged-out-local-only' | 'cancelled' | 'save-failed', error?: Error }>}
 */
export async function logoutFlow(deps) {
  if (!deps.saveLocal()) {
    const error = new Error('Der Spielstand ließ sich auf diesem Gerät nicht speichern (Speicher voll oder gesperrt).');
    await Promise.resolve(deps.offerExport(error, deps.snapshot())).catch(() => {});
    return { outcome: 'save-failed', error };
  }
  let syncError = null;
  try {
    await deps.upload();
  } catch (err) {
    syncError = asError(err);
  }
  if (syncError) {
    const choice = await deps.askOnSyncFailure(syncError);
    if (choice !== 'logout') return { outcome: 'cancelled', error: syncError };
  }
  await Promise.resolve().then(() => deps.revokeSession()).catch(() => {});
  deps.logoutLocal();
  deps.reload();
  return syncError ? { outcome: 'logged-out-local-only', error: syncError } : { outcome: 'logged-out' };
}

/**
 * Lokalen Stand ausdrücklich ins angemeldete Konto übernehmen.
 * @param {object} deps
 * @param {object} deps.entry                                Eintrag aus listLocalSaves
 * @param {(entry: object) => Promise<boolean>} deps.confirm  ausdrückliche Bestätigung
 * @param {(key: string) => object|null} deps.readSave       Stand des Eintrags
 * @param {(save: object) => object} deps.prepare            normalisieren, Offline-Ertrag nachrechnen, Upload-Format
 * @param {() => boolean} deps.backupCurrent                 bisherigen Kontostand als Sicherung ablegen
 * @param {(save: object) => Promise<{ revision: number }>} deps.upload   expliziter Upload; wirft, wenn gesperrt/abgelehnt
 * @param {(save: object) => boolean} deps.applyLocal        Stand übernehmen und im Kontoschlüssel speichern
 * @param {(key: string) => unknown} deps.removeSource
 * @returns {Promise<{ outcome: 'cancelled' | 'missing' | 'backup-failed' | 'upload-failed' | 'adopted' | 'adopted-unsaved', error?: Error }>}
 */
export async function adoptLocalSave(deps) {
  const raw = deps.readSave(deps.entry.key);
  if (!raw) return { outcome: 'missing' };
  if (!(await deps.confirm(deps.entry))) return { outcome: 'cancelled' };
  const save = deps.prepare(raw);
  if (!deps.backupCurrent()) {
    return { outcome: 'backup-failed', error: new Error('Der bisherige Kontostand ließ sich nicht sichern – nichts übernommen.') };
  }
  // Erfolgreich erst, wenn der Server genau diesen Stand mit einer neuen Revision bestätigt (Fix-Welle 6)
  try {
    const confirmed = await deps.upload(save);
    if (!Number.isSafeInteger(confirmed?.revision)) throw new Error('Der Server hat den übernommenen Stand nicht bestätigt.');
  } catch (err) {
    return { outcome: 'upload-failed', error: asError(err) };
  }
  const savedLocally = deps.applyLocal(save);
  // Quelle erst entfernen, wenn der Stand in der Cloud und lokal unter dem Konto liegt
  if (savedLocally) deps.removeSource(deps.entry.key);
  return { outcome: savedLocally ? 'adopted' : 'adopted-unsaved' };
}
