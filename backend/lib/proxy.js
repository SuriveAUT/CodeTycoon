// trust proxy (CT-N4): hinter dem Reverse-Proxy ist req.socket.remoteAddress immer die Proxy-IP. Ohne trust proxy
// teilen sich alle Clients ein IP-Rate-Limit (11 Login-Versuche sperren alle). Mit der richtigen Hop-Zahl liest
// Express die Client-IP aus X-Forwarded-For.
//
// TRUST_PROXY:
//   nicht gesetzt  → Produktion (NODE_ENV=production, z. B. Docker): 1 Hop (ein Reverse-Proxy davor), sonst aus
//   false / 0      → aus (Server direkt im Internet; X-Forwarded-For wird ignoriert)
//   1, 2, …        → Anzahl vertrauenswürdiger Proxies vor der App
//   Adressliste    → z. B. "loopback, 10.0.0.0/8" (nur diese Proxies)
//   true           → abgelehnt: jeder Client könnte seine IP per X-Forwarded-For frei wählen
function parseTrustProxy(raw, nodeEnv) {
  const value = raw === undefined ? '' : String(raw).trim();
  if (value === '') return nodeEnv === 'production' ? 1 : false;
  const lower = value.toLowerCase();
  if (['false', '0', 'off', 'no'].includes(lower)) return false;
  if (lower === 'true') {
    throw new Error('TRUST_PROXY=true ist unsicher (Client-IP frei fälschbar). Bitte die Anzahl der Proxies (z. B. 1) oder ihre Adressen angeben.');
  }
  if (/^\d+$/.test(value)) return Number(value);
  const list = value.split(',').map((s) => s.trim()).filter(Boolean);
  if (!list.length) return false;
  return list;
}

module.exports = { parseTrustProxy };
