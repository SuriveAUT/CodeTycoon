export function escapeHtml(value) {
  const str = String(value ?? '');
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}


// Zahlen aus dem Spielstand vor dem Einsetzen in HTML (Fix-Welle 2, Fund 4): nie den Rohwert interpolieren
export function safeNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function safeInt(value, fallback = 0) {
  return Math.floor(safeNum(value, fallback));
}

// Kennungen in Attributen (Icon-IDs, CSS-Klassen): nur [A-Za-z0-9_-]
export function safeToken(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9_-]/g, '');
}
