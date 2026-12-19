// trust proxy (CT-N4): hinter dem Reverse-Proxy ist req.socket.remoteAddress immer die Proxy-IP. Ohne trust proxy
// teilen sich alle Clients ein IP-Rate-Limit (11 Login-Versuche sperren alle). Mit der richtigen Hop-Zahl liest
// Express die Client-IP aus X-Forwarded-For.
//
// TRUST_PROXY (Fix-Welle 2, Fund 5: Standard ist jetzt immer AUS – auch in Produktion):
//   nicht gesetzt  → aus (X-Forwarded-For wird ignoriert, req.ip = direkte Gegenstelle)
//   false / 0      → aus
//   1 … 10         → Anzahl vertrauenswürdiger Proxies vor der App (Standard-Deploy hinter Caddy/nginx: 1)
//   Adressliste    → z. B. "loopback, 10.0.0.0/8, 172.16.0.5" (nur diese Proxies; IPv4/IPv6 mit optionalem /Präfix
//                    oder die Express-Namen loopback, linklocal, uniquelocal)
//   true / Unsinn  → abgelehnt (Start bricht ab): jeder Client könnte seine IP per X-Forwarded-For frei wählen
const MAX_HOPS = 10;
const NAMED_RANGES = new Set(['loopback', 'linklocal', 'uniquelocal']);
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(\/(3[0-2]|[12]?\d))?$/;
const IPV6 = /^[0-9a-f:.]*:[0-9a-f:.]*(\/(12[0-8]|1[01]\d|[1-9]?\d))?$/i;

function parseTrustProxy(raw) {
  const value = raw === undefined || raw === null ? '' : String(raw).trim();
  if (value === '') return false;
  const lower = value.toLowerCase();
  if (['false', '0', 'off', 'no'].includes(lower)) return false;
  if (lower === 'true') {
    throw new Error('TRUST_PROXY=true ist unsicher (Client-IP frei fälschbar). Bitte die Anzahl der Proxies (z. B. 1) oder ihre Adressen angeben.');
  }
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    if (hops > MAX_HOPS) throw new Error(`TRUST_PROXY=${value}: höchstens ${MAX_HOPS} Proxy-Hops.`);
    return hops;
  }
  const list = value.split(',').map((s) => s.trim()).filter(Boolean);
  const invalid = list.filter((entry) => !NAMED_RANGES.has(entry.toLowerCase()) && !IPV4.test(entry) && !IPV6.test(entry));
  if (invalid.length) {
    throw new Error(`TRUST_PROXY enthält ungültige Einträge: ${invalid.join(', ')} (erlaubt: Hop-Zahl oder IP/CIDR-Liste).`);
  }
  return list.length ? list : false;
}

module.exports = { parseTrustProxy };
