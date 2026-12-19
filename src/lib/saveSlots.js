// Lokale Spielstände pro Identität (Fix-Welle 4, Vereinfachung A).
//
// Jede Identität hat ihren eigenen Schlüssel: `codetycoon_save:guest` bzw. `codetycoon_save:account:<userId>`.
// Der Autosave schreibt nur in den Schlüssel der Identität, mit der die Seite geladen wurde (lib/saveSession.js).
// Nichts hier löscht automatisch einen Stand: Logout wechselt nur die Identität, Konto-Sicherungen und der alte
// gemeinsame Stand (falls er nicht zum Gast-Stand wurde) bleiben liegen, bis der Spieler sie übernimmt oder in der
// Speicherverwaltung ausdrücklich löscht.
//
// Alle Funktionen nehmen den Speicher optional als Parameter, damit sie ohne Browser testbar sind.

export const SLOT_PREFIX = 'codetycoon_save:';
export const SLOT_META_PREFIX = 'codetycoon_slotmeta:';
export const GUEST_SLOT = 'guest';
// Gemeinsamer Spielstand aller Identitäten bis Fix-Welle 3
export const LEGACY_SAVE_KEY = 'dev-tycoon-save-v1';
// Konto-Sicherung aus Fix-Welle 3 (`…:<userId>`) und neue Sicherungen vor einer Übernahme (`…:<userId>:<Zeit>`)
export const BACKUP_PREFIX = 'codetycoon_account_backup:';
// Markierung aus Fix-Welle 2 (nur Name, ohne Stand) – wird nur noch aufgeräumt
export const LEGACY_PENDING_KEY = 'codetycoon_unsynced_backup';
export const MIGRATION_FLAG = 'codetycoon_slots_migrated_v1';

export function defaultStorage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function normalizeUserId(userId) {
  const text = String(userId ?? '').trim();
  return /^[1-9]\d{0,15}$/.test(text) ? text : null;
}

export function slotForUser(userId) {
  const id = normalizeUserId(userId);
  return id ? `account:${id}` : GUEST_SLOT;
}

export function slotUserId(slot) {
  const m = /^account:(\d+)$/.exec(String(slot || ''));
  return m ? normalizeUserId(m[1]) : null;
}

export function slotKey(slot) { return SLOT_PREFIX + slot; }

function parseObject(raw) {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// Schreibt und bestätigt durch Zurücklesen. false bei vollem oder gesperrtem Speicher.
export function writeVerified(key, value, st = defaultStorage()) {
  if (!st) return false;
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  try {
    st.setItem(key, raw);
    return st.getItem(key) === raw;
  } catch {
    return false;
  }
}

export function readSlot(slot, st = defaultStorage()) {
  try { return parseObject(st?.getItem(slotKey(slot))); } catch { return null; }
}

export function writeSlot(slot, save, st = defaultStorage()) {
  return writeVerified(slotKey(slot), save, st);
}

// Ob dieser Konto-Schlüssel schon einmal mit dem Cloud-Stand abgeglichen wurde. Vorher gewinnt beim ersten
// erfolgreichen Laden immer der Cloud-Stand (ein lokaler Stand ohne Cloud-Abgleich darf nie hochgeladen werden).
export function readSlotMeta(slot, st = defaultStorage()) {
  try { return parseObject(st?.getItem(SLOT_META_PREFIX + slot)) || {}; } catch { return {}; }
}

export function markCloudReconciled(slot, at = Date.now(), st = defaultStorage()) {
  return writeVerified(SLOT_META_PREFIX + slot, { ...readSlotMeta(slot, st), reconciledAt: at }, st);
}

// Letzte vom Server bestätigte Cloud-Revision dieses Kontoschlüssels (Fix-Welle 6). Jeder Upload sendet sie als
// baseRevision; weicht die Cloud ab, antwortet der Server mit 409 statt zu überschreiben.
export function markCloudRevision(slot, revision, at = Date.now(), st = defaultStorage()) {
  return writeVerified(SLOT_META_PREFIX + slot, { ...readSlotMeta(slot, st), reconciledAt: at, revision }, st);
}

function backupKeyFor(userId, at) {
  const id = normalizeUserId(userId);
  if (!id) throw new Error('Konto-ID unbekannt – die Sicherung kann keinem Konto zugeordnet werden.');
  return `${BACKUP_PREFIX}${id}:${Math.floor(Number(at) || Date.now())}`;
}

// Sicherung eines Kontostands (z. B. bevor ein Gastfortschritt ihn ersetzt). Gibt den Schlüssel oder null zurück.
export function writeAccountBackup(userId, username, save, st = defaultStorage(), at = Date.now()) {
  const key = backupKeyFor(userId, at);
  const ok = writeVerified(key, { userId: normalizeUserId(userId), username: String(username || ''), at, save }, st);
  return ok ? key : null;
}

function describeSave(save) {
  const stats = save?.stats || {};
  return {
    lastSave: Number(stats.lastSave) || 0,
    lifetime: Number(stats.lifetime) || 0,
    prestigeCount: Number(stats.prestigeCount) || 0,
  };
}

function storageKeys(st) {
  if (!st) return [];
  if (typeof st.length === 'number' && typeof st.key === 'function') {
    const keys = [];
    for (let i = 0; i < st.length; i++) { const k = st.key(i); if (k != null) keys.push(k); }
    return keys;
  }
  if (typeof st.keys === 'function') return [...st.keys()];
  return [];
}

/**
 * Alle lokalen Spielstände auf diesem Gerät.
 * kind: 'slot' (Identität), 'legacy' (gemeinsamer Stand bis Fix-Welle 3), 'backup' (Konto-Sicherung)
 */
export function listLocalSaves(st = defaultStorage()) {
  const out = [];
  for (const key of storageKeys(st)) {
    let raw = null;
    try { raw = st.getItem(key); } catch { continue; }
    if (key.startsWith(SLOT_PREFIX)) {
      const slot = key.slice(SLOT_PREFIX.length);
      if (slot !== GUEST_SLOT && !slotUserId(slot)) continue;
      const save = parseObject(raw);
      if (!save) continue;
      out.push({ key, kind: 'slot', slot, userId: slotUserId(slot), bytes: raw.length, ...describeSave(save) });
    } else if (key === LEGACY_SAVE_KEY) {
      const save = parseObject(raw);
      if (!save) continue;
      out.push({ key, kind: 'legacy', slot: null, userId: null, bytes: raw.length, ...describeSave(save) });
    } else if (key.startsWith(BACKUP_PREFIX)) {
      const m = /^(\d+)(?::(\d+))?$/.exec(key.slice(BACKUP_PREFIX.length));
      const entry = parseObject(raw);
      const userId = normalizeUserId(m?.[1]);
      if (!userId || !entry || entry.userId !== userId || !entry.save || typeof entry.save !== 'object') continue;
      out.push({
        key, kind: 'backup', slot: null, userId, username: String(entry.username || ''), at: Number(entry.at) || 0,
        bytes: raw.length, ...describeSave(entry.save),
      });
    }
  }
  const order = { slot: 0, backup: 1, legacy: 2 };
  return out.sort((a, b) => order[a.kind] - order[b.kind] || String(a.key).localeCompare(String(b.key)));
}

// Spielstand eines Eintrags aus listLocalSaves (bei Sicherungen nur der Stand, ohne Hülle)
export function readEntrySave(key, st = defaultStorage()) {
  let raw = null;
  try { raw = st?.getItem(key); } catch { return null; }
  const value = parseObject(raw);
  if (!value) return null;
  if (key.startsWith(BACKUP_PREFIX)) return value.save && typeof value.save === 'object' ? value.save : null;
  return value;
}

export function removeEntry(key, st = defaultStorage()) {
  if (!(key.startsWith(SLOT_PREFIX) || key.startsWith(BACKUP_PREFIX) || key === LEGACY_SAVE_KEY)) return false;
  try { st?.removeItem(key); return true; } catch { return false; }
}

// Welche Einträge darf die aktuelle Identität in ihr Konto übernehmen? Nur den Gaststand, den alten gemeinsamen
// Stand und Sicherungen desselben Kontos – nie den Stand eines anderen Kontos und nie den eigenen aktiven Schlüssel.
export function canAdoptEntry(entry, activeSlot) {
  const userId = slotUserId(activeSlot);
  if (!userId || !entry) return false;
  if (entry.kind === 'slot') return entry.slot === GUEST_SLOT;
  if (entry.kind === 'legacy') return true;
  if (entry.kind === 'backup') return entry.userId === userId;
  return false;
}

/**
 * Einmalige Einsortierung alter Schlüssel (Fix-Welle 5, B1). Der alte gemeinsame Stand kommt NIE automatisch in ein
 * Konto, egal mit welcher Identität die Seite lädt: Ist der Gastschlüssel leer, wird er zum Gast-Stand (kopiert,
 * bestätigt, dann der alte Schlüssel entfernt). Sonst bleibt er als Importquelle „Alter lokaler Stand“ liegen, die nur
 * per Klick und Bestätigung übernommen wird. Konto-Sicherungen bleiben unangetastet.
 * @returns {{ migrated: boolean, copiedTo?: string }}
 */
export function migrateLegacySaves({ storage: st = defaultStorage() } = {}) {
  if (!st) return { migrated: false };
  try { if (st.getItem(MIGRATION_FLAG) === '1') return { migrated: false }; } catch { return { migrated: false }; }
  let copiedTo;
  let raw = null;
  try { raw = st.getItem(LEGACY_SAVE_KEY); } catch { /* egal */ }
  if (raw && parseObject(raw) && !readSlot(GUEST_SLOT, st)) {
    if (!writeVerified(slotKey(GUEST_SLOT), raw, st)) return { migrated: false };   // beim nächsten Start erneut
    try { st.removeItem(LEGACY_SAVE_KEY); } catch { /* bleibt dann als Importquelle */ }
    copiedTo = GUEST_SLOT;
  }
  try { st.removeItem(LEGACY_PENDING_KEY); } catch { /* egal */ }
  writeVerified(MIGRATION_FLAG, '1', st);
  return { migrated: true, copiedTo };
}
