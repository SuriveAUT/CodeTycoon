// Einfaches Rate-Limit je Schlüssel (Standard: Client-IP) und Zeitfenster.
// req.ip ist nur hinter dem Reverse-Proxy korrekt, wenn trust proxy gesetzt ist (lib/proxy.js, app.js).
// keyOf darf null liefern → kein Limit für diese Anfrage (z. B. ohne Benutzername).
const byIp = (req) => req.ip || req.socket?.remoteAddress || 'unknown';

function makeRateLimit(maxReqs, windowMs, keyOf = byIp, message = 'Zu viele Anfragen. Kurz warten.') {
  const buckets = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [key, r] of buckets.entries()) {
      if (now > r.resetAt) buckets.delete(key);
    }
  }, windowMs).unref();
  return (req, res, next) => {
    const key = keyOf(req);
    if (key === null || key === undefined) return next();
    const now = Date.now();
    let r = buckets.get(key);
    if (!r || now > r.resetAt) r = { count: 0, resetAt: now + windowMs };
    r.count++;
    buckets.set(key, r);
    if (r.count > maxReqs) {
      res.setHeader('Retry-After', String(Math.ceil((r.resetAt - now) / 1000)));
      return res.status(429).json({ error: message });
    }
    next();
  };
}

module.exports = { makeRateLimit, byIp };
