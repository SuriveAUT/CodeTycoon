// Ein-Tab-Sperre (Fix-Welle 5, A): nur EIN Tab je Browser spielt und synchronisiert.
//
// Besitz = Eintrag OWNER_KEY im localStorage mit der Kennung dieses Seitenaufrufs. Jeder Speicher- und Upload-Pfad
// fragt synchron `isActive()`; ein Tab, dessen Kennung dort nicht mehr steht, schreibt und lädt nichts mehr hoch.
// Wer den Eintrag setzen darf, regelt:
//   - navigator.locks (exklusive Web-Sperre; „Hier weiterspielen“ = steal, die Sperre des alten Tabs bricht ab)
//   - sonst ein Herzschlag im Eintrag selbst (ein Eintrag mit frischem Herzschlag gehört einem lebenden Tab)
// Verlust (Sperre gestohlen, Eintrag überschrieben, `storage`-Ereignis) meldet `onLost` genau einmal.
//
// Alle Abhängigkeiten kommen optional herein, damit die Sperre ohne Browser testbar ist.

export const LOCK_NAME = 'codetycoon-active-tab';
export const OWNER_KEY = 'codetycoon_active_tab';
export const TAKEOVER_FLAG = 'codetycoon_takeover';
export const HEARTBEAT_MS = 2000;
export const STALE_MS = 6000;

function randomId() {
  try { return globalThis.crypto.randomUUID(); } catch { return `${Date.now()}-${Math.random().toString(36).slice(2)}`; }
}

export function createTabLock({
  locks = globalThis.navigator?.locks || null,
  storage = (() => { try { return globalThis.localStorage || null; } catch { return null; } })(),
  now = () => Date.now(),
  setTimer = (fn, ms) => setInterval(fn, ms),
  clearTimer = (id) => clearInterval(id),
  wait = (ms) => new Promise(r => setTimeout(r, ms)),
  tabId = randomId(),
} = {}) {
  let held = false;
  let lost = false;
  let timer = null;
  let releaseLock = null;
  const lostHandlers = [];

  function readOwner() {
    try {
      const v = JSON.parse(storage?.getItem(OWNER_KEY) || 'null');
      return v && typeof v === 'object' ? v : null;
    } catch { return null; }
  }
  function writeOwner() {
    try { storage?.setItem(OWNER_KEY, JSON.stringify({ id: tabId, at: now() })); } catch { /* Speicher gesperrt */ }
  }
  function ownsKey() { return readOwner()?.id === tabId; }

  function markLost() {
    if (lost || !held) return;
    lost = true;
    held = false;
    if (timer !== null) { clearTimer(timer); timer = null; }
    for (const fn of lostHandlers.splice(0)) { try { fn(); } catch { /* egal */ } }
  }

  // Regelmäßig: Eintrag prüfen (überschrieben = verloren), ohne Web-Sperre zusätzlich den Herzschlag schreiben
  function startBeat() {
    timer = setTimer(() => {
      if (!held) return;
      if (!ownsKey()) { markLost(); return; }
      if (!locks) writeOwner();
    }, HEARTBEAT_MS);
  }

  function becomeOwner() {
    held = true;
    lost = false;
    writeOwner();
    startBeat();
    return true;
  }

  // Web-Sperre anfordern. Ergebnis: true, sobald gehalten; false, wenn (ohne steal) ein anderer Tab sie hält.
  function requestWebLock(steal) {
    return new Promise((resolve) => {
      const opts = steal ? { steal: true } : { ifAvailable: true };
      locks.request(LOCK_NAME, opts, (lock) => {
        if (!lock) { resolve(false); return undefined; }
        becomeOwner();
        resolve(true);
        return new Promise((done) => { releaseLock = done; });
      }).catch(() => { markLost(); resolve(false); });
    });
  }

  function heartbeatFree() {
    const owner = readOwner();
    return !owner || owner.id === tabId || !(now() - Number(owner.at || 0) < STALE_MS);
  }

  const api = {
    tabId,
    usesWebLocks: Boolean(locks),

    /** Ohne Übernahme anfordern. Nach einem Reload kann die alte Sperre kurz noch stehen: wenige Versuche. */
    async acquire({ attempts = 3, gapMs = 400 } = {}) {
      for (let i = 0; i < attempts; i++) {
        if (i > 0) await wait(gapMs);
        if (locks) { if (await requestWebLock(false)) return true; }
        else if (heartbeatFree()) return becomeOwner();
      }
      return false;
    },

    /** „Hier weiterspielen“: Sperre übernehmen, der bisherige Tab friert ein. */
    async takeOver() {
      if (locks) return requestWebLock(true);
      return becomeOwner();
    },

    /** Synchron: darf dieser Tab speichern und hochladen? */
    isActive() { return held && !lost && ownsKey(); },

    onLost(fn) { lostHandlers.push(fn); },

    /** `storage`-Ereignis eines anderen Tabs auswerten (OWNER_KEY überschrieben oder Speicher geleert). */
    handleStorageEvent(e) {
      if (!held) return;
      if (e && e.key !== null && e.key !== OWNER_KEY) return;
      if (!ownsKey()) markLost();
    },

    /** Beim Verlassen der Seite: Eintrag und Sperre freigeben, damit der Reload sofort wieder spielen darf. */
    release() {
      if (held && ownsKey()) { try { storage?.removeItem(OWNER_KEY); } catch { /* egal */ } }
      held = false;
      if (timer !== null) { clearTimer(timer); timer = null; }
      if (releaseLock) { releaseLock(); releaseLock = null; }
    },
  };
  return api;
}

let singleton = null;
// Sperre dieses Seitenaufrufs (Browser). Tests bauen eigene über createTabLock.
export function getTabLock() {
  if (!singleton) singleton = createTabLock();
  return singleton;
}
