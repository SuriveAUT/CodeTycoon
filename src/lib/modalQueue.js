// Dialoge nacheinander statt übereinander (Fix-Welle 4, Fund B1).
//
// Ein neuer Dialog überschreibt nie einen offenen: er wartet, bis der offene geschlossen ist. So kann ein
// verzögerter Willkommens- oder Doktrin-Dialog die Antwort einer laufenden Frage (z. B. Abmelden, Übernahme) nicht
// mehr abfangen. Mit `key` wird derselbe Dialog nicht doppelt eingereiht.
//
// view.show(spec) zeigt einen Dialog an, view.hide() blendet ihn aus.

export function createModalQueue(view) {
  const waiting = [];
  let current = null;

  function pump() {
    if (current || !waiting.length) return;
    current = waiting.shift();
    view.show(current);
  }

  return {
    /**
     * @param {{ title: string, message: string, buttons: object[], key?: string, onClose?: (result: string) => void }} spec
     * @returns {Promise<string>} action des geklickten Buttons ('cancel' bei Esc/Overlay, 'duplicate' wenn schon da)
     */
    open(spec) {
      if (spec.key && (current?.key === spec.key || waiting.some(w => w.key === spec.key))) return Promise.resolve('duplicate');
      return new Promise(resolve => {
        waiting.push({ ...spec, resolve });
        pump();
      });
    },
    // Schließt nur den offenen Dialog; onClose läuft noch vor dem nächsten (Eingaben auslesen)
    close(result) {
      if (!current) return false;
      const done = current;
      current = null;
      try { done.onClose?.(result); } catch (err) { console.warn('Dialog onClose', err); }
      view.hide();
      done.resolve(result);
      pump();
      return true;
    },
    isOpen() { return current !== null; },
    currentKey() { return current?.key ?? null; },
    waitingCount() { return waiting.length; },
  };
}
