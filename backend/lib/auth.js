// Zentrale JWT-Logik für alle Routen (Signieren, Prüfen, Middleware).
//
// Sitzungen (CT-N8): Das Token trägt token_version (tv). requireAuth/optionalAuth/authenticate gleichen sie mit der
// DB ab – ein Passwort-Reset erhöht die Version und macht alle alten Tokens ungültig; ein gelöschter Account ebenso.
// req.user.username kommt aus der DB, nicht aus dem Token (Admin-Recht, Umbenennungen).
//
// Schlüssel (CT-N2): JWT_SECRET muss gesetzt und mindestens MIN_SECRET_LENGTH Zeichen lang sein. Fehlt er oder ist er
// zu kurz, startet der Server nicht (assertJwtSecret() in server.js) – außer bei NODE_ENV=development oder test:
// dann gibt es einen zufälligen Schlüssel pro Prozess (Tokens gelten nur bis zum Neustart). Einen festen
// Ersatzschlüssel gibt es nicht mehr.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { isAdminRow } = require('./admin');

const MIN_SECRET_LENGTH = 32;
const ALGORITHM = 'HS256';
const TOKEN_TTL = '7d';
// Admin-Tokens leben kürzer (Fix-Welle 2, Fund 7): ein abgegriffenes Admin-Token ist höchstens einen halben Tag nutzbar
const ADMIN_TOKEN_TTL = '12h';
// Früher im Code stehende bzw. dokumentierte Platzhalter – nie als echter Schlüssel akzeptieren
const KNOWN_PLACEHOLDERS = new Set(['very_secret_key_change_in_production', 'change_me']);
const DEV_ENVS = new Set(['development', 'test']);

let cachedSecret = null;

// Fix-Welle 2, Fund 11: triviale Schlüssel erkennen (lang, aber erratbar). Zufällige Hex-/Base64-Werte haben bei
// 32+ Zeichen deutlich mehr als 10 verschiedene Zeichen und kein kurzes Wiederholungsmuster.
const MIN_DISTINCT_CHARS = 10;
const MAX_REPEAT_PERIOD = 16;
function trivialSecretReason(secret) {
  const distinct = new Set(secret).size;
  if (distinct < MIN_DISTINCT_CHARS) return `nur ${distinct} verschiedene Zeichen`;
  for (let period = 1; period <= MAX_REPEAT_PERIOD && period * 2 <= secret.length; period++) {
    let repeats = true;
    for (let i = period; i < secret.length; i++) {
      if (secret[i] !== secret[i - period]) { repeats = false; break; }
    }
    if (repeats) return `wiederholt ein Muster aus ${period} Zeichen`;
  }
  return null;
}

function isDevEnvironment(env = process.env) {
  return DEV_ENVS.has(String(env.NODE_ENV || '').trim());
}

// Prüft die Konfiguration und liefert { secret, source } oder wirft einen Fehler mit verständlicher Meldung.
function resolveJwtSecret(env = process.env) {
  const configured = env.JWT_SECRET;
  if (configured !== undefined && configured !== '') {
    if (KNOWN_PLACEHOLDERS.has(configured)) {
      throw new Error('JWT_SECRET ist ein öffentlich bekannter Platzhalter. Bitte einen eigenen zufälligen Wert setzen.');
    }
    if (configured.trim() !== configured) {
      throw new Error('JWT_SECRET beginnt oder endet mit Leerzeichen/Zeilenumbruch. Bitte den Wert ohne Leerraum setzen.');
    }
    if (configured.length < MIN_SECRET_LENGTH) {
      throw new Error(`JWT_SECRET ist zu kurz (${configured.length} Zeichen, mindestens ${MIN_SECRET_LENGTH}).`);
    }
    const weakness = trivialSecretReason(configured);
    if (weakness) {
      throw new Error(`JWT_SECRET ist zu einfach (${weakness}). Bitte z. B. mit "openssl rand -hex 32" erzeugen.`);
    }
    return { secret: configured, source: 'env' };
  }
  if (isDevEnvironment(env)) {
    return { secret: crypto.randomBytes(48).toString('base64'), source: 'random' };
  }
  throw new Error('JWT_SECRET fehlt. Ohne Schlüssel startet der Server nur mit NODE_ENV=development.');
}

function getJwtSecret() {
  if (!cachedSecret) {
    const { secret, source } = resolveJwtSecret();
    if (source === 'random') {
      console.warn('[Auth] Kein JWT_SECRET gesetzt – Entwicklungsmodus mit zufälligem Schlüssel (Logins gelten bis zum Neustart).');
    }
    cachedSecret = secret;
  }
  return cachedSecret;
}

// Beim Start aufrufen: wirft, wenn die Konfiguration unsicher ist (Fail-Closed).
function assertJwtSecret() {
  getJwtSecret();
}

function signToken(user) {
  const tv = Number.isSafeInteger(user.token_version) ? user.token_version : 0;
  const expiresIn = isAdminRow(user) ? ADMIN_TOKEN_TTL : TOKEN_TTL;
  const adm = isAdminRow(user) ? 1 : 0;
  // adm (Fix-Welle 3, Fund 5): die Rolle zum Anmeldezeitpunkt. Weicht sie später ab (ADMIN_USER_ID geändert,
  // is_admin gesetzt/entzogen), ist das Token ungültig – ein Rollenwechsel braucht eine neue Anmeldung und damit
  // auch die passende Lebensdauer (Admin 12 h).
  return jwt.sign({ id: user.id, username: user.username, tv, adm }, getJwtSecret(), { algorithm: ALGORITHM, expiresIn });
}

function bearerToken(req) {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

// Payload des Bearer-Tokens oder null (nur Signatur/Ablauf; authenticate prüft zusätzlich gegen die DB)
function verifyToken(req) {
  const token = bearerToken(req);
  if (!token) return null;
  try {
    const payload = jwt.verify(token, getJwtSecret(), { algorithms: [ALGORITHM] });
    if (!payload || typeof payload !== 'object' || payload.id === undefined) return null;
    return payload;
  } catch {
    return null;
  }
}

// Nutzer zum Token aus der DB: { id, username, isAdmin } oder null (Token ungültig, Account weg, Version veraltet,
// Rolle seit der Anmeldung geändert).
// isAdmin kommt aus users.is_admin / ADMIN_USER_ID (lib/admin.js), nie aus dem Token oder dem Namen.
function authenticate(req) {
  const payload = verifyToken(req);
  if (!payload) return Promise.resolve(null);
  const db = require('../db'); // erst hier laden: Tests der Schlüssel-Logik sollen keine DB öffnen
  return new Promise((resolve) => {
    db.get('SELECT id, username, token_version, is_admin FROM users WHERE id = ?', [payload.id], (err, row) => {
      if (err || !row) return resolve(null);
      if ((Number(payload.tv) || 0) !== (row.token_version || 0)) return resolve(null);
      const isAdmin = isAdminRow(row);
      // Token ohne adm (vor Fix-Welle 3 ausgestellt) zählt als Nicht-Admin
      if ((Number(payload.adm) === 1) !== isAdmin) return resolve(null);
      resolve({ id: row.id, username: row.username, isAdmin });
    });
  });
}

// Nur mit gültigem Token. 401 = keine gültige Sitzung (fehlt, abgelaufen, widerrufen) -> Client meldet ab.
// 403 bleibt für "angemeldet, aber nicht erlaubt" (Admin-Routen, Chat-Sperre) und führt nicht zum Logout
// (Fix-Welle 2, Fund 6).
function requireAuth(req, res, next) {
  if (!bearerToken(req)) return res.status(401).json({ error: 'Nicht authentifiziert.' });
  authenticate(req).then((user) => {
    if (!user) return res.status(401).json({ error: 'Sitzung ungültig oder abgelaufen.' });
    req.user = user;
    next();
  }, next);
}

// Token optional: req.user ist der Nutzer oder null
function optionalAuth(req, _res, next) {
  authenticate(req).then((user) => { req.user = user; next(); }, next);
}

// Nur für Tests: zwischengespeicherten Schlüssel verwerfen
function _resetForTests() {
  cachedSecret = null;
}

module.exports = {
  MIN_SECRET_LENGTH,
  TOKEN_TTL,
  ADMIN_TOKEN_TTL,
  resolveJwtSecret,
  getJwtSecret,
  assertJwtSecret,
  signToken,
  verifyToken,
  authenticate,
  requireAuth,
  optionalAuth,
  _resetForTests,
};
