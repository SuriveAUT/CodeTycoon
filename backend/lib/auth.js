// Zentrale JWT-Logik für alle Routen (Signieren, Prüfen, Middleware).
//
// Schlüssel (CT-N2): JWT_SECRET muss gesetzt und mindestens MIN_SECRET_LENGTH Zeichen lang sein. Fehlt er oder ist er
// zu kurz, startet der Server nicht (assertJwtSecret() in server.js) – außer bei NODE_ENV=development oder test:
// dann gibt es einen zufälligen Schlüssel pro Prozess (Tokens gelten nur bis zum Neustart). Einen festen
// Ersatzschlüssel gibt es nicht mehr.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const MIN_SECRET_LENGTH = 32;
const ALGORITHM = 'HS256';
const TOKEN_TTL = '7d';
// Früher im Code stehende bzw. dokumentierte Platzhalter – nie als echter Schlüssel akzeptieren
const KNOWN_PLACEHOLDERS = new Set(['very_secret_key_change_in_production', 'change_me']);
const DEV_ENVS = new Set(['development', 'test']);

let cachedSecret = null;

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
    if (configured.length < MIN_SECRET_LENGTH) {
      throw new Error(`JWT_SECRET ist zu kurz (${configured.length} Zeichen, mindestens ${MIN_SECRET_LENGTH}).`);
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
  return jwt.sign({ id: user.id, username: user.username }, getJwtSecret(), { algorithm: ALGORITHM, expiresIn: TOKEN_TTL });
}

function bearerToken(req) {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

// Payload des Bearer-Tokens oder null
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

// Nur mit gültigem Token: 401 ohne Token, 403 bei ungültigem
function requireAuth(req, res, next) {
  if (!bearerToken(req)) return res.status(401).json({ error: 'Nicht authentifiziert.' });
  const user = verifyToken(req);
  if (!user) return res.status(403).json({ error: 'Token ungültig.' });
  req.user = user;
  next();
}

// Token optional: req.user ist der Nutzer oder null
function optionalAuth(req, _res, next) {
  req.user = verifyToken(req);
  next();
}

// Nur für Tests: zwischengespeicherten Schlüssel verwerfen
function _resetForTests() {
  cachedSecret = null;
}

module.exports = {
  MIN_SECRET_LENGTH,
  resolveJwtSecret,
  getJwtSecret,
  assertJwtSecret,
  signToken,
  verifyToken,
  requireAuth,
  optionalAuth,
  _resetForTests,
};
