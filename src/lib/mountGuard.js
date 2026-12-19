// Start der App nach dem Cloud-Load (Fix-Welle 6). Zwischen dem Start des Loads und seiner Antwort kann die App
// abgebaut werden (Tab verliert die Ein-Tab-Sperre, „Hier weiterspielen“ in einem anderen Tab). Nach jedem `await`
// wird deshalb geprüft, ob die App noch lebt und der Tab die Sperre hält; sonst wird abgebrochen – keine Timer,
// keine Listener, keine Metadaten.

/**
 * @param {object} deps
 * @param {boolean} deps.isAccount                 Konto-Identität (sonst Gast: kein Cloud-Load)
 * @param {() => Promise<object>} deps.reconcile   Cloud-Stand laden und abgleichen
 * @param {() => boolean} deps.isAlive             App montiert UND Tab hält die Sperre
 * @param {(result: object) => void} [deps.onResult]  Ergebnis melden (nur, wenn noch lebendig)
 * @param {(result: object) => void} deps.finish   Timer, Listener, Spielschleife starten
 * @returns {Promise<{ aborted: boolean, result: object }>}
 */
export async function startAfterCloudLoad({ isAccount, reconcile, isAlive, onResult, finish }) {
  let result = { outcome: 'guest' };
  if (isAccount) {
    try {
      result = await reconcile();
    } catch (error) {
      result = { outcome: 'load-failed', error };
    }
    if (!isAlive()) return { aborted: true, result };
    if (onResult) onResult(result);
  }
  if (!isAlive()) return { aborted: true, result };
  finish(result);
  return { aborted: false, result };
}

// Start-Load gescheitert: der lokale Stand ist evtl. veraltet. Dann beim Start weder Offline-Zeit nachrechnen noch
// speichern – sonst rückt sein `lastSave` künstlich vor und er wirkt neuer als der Cloud-Stand.
export function cloudLoadFailed(result) {
  return ['load-failed', 'account-mismatch', 'backup-failed', 'session-ended'].includes(result?.outcome);
}
