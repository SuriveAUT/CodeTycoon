const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const { isAdminRow } = require('../lib/admin');
const { signToken, requireAuth } = require('../lib/auth');
const { validateUsernamePolicy } = require('../lib/usernamePolicy');

const { makeRateLimit } = require('../lib/rateLimit');

// Max. 10 Auth-Versuche je Client-IP in 15 Minuten (Client-IP über trust proxy, CT-N4); zusätzlich je Benutzername,
// damit ein Angreifer mit vielen IPs nicht unbegrenzt Passwörter für ein Konto durchprobieren kann.
const RATE_WINDOW_MS = 15 * 60 * 1000;
// Mindestlänge für neue Passwörter (CT-N8); bestehende kürzere Passwörter funktionieren beim Login weiter
const MIN_PASSWORD_LENGTH = 10;
const AUTH_MSG = 'Zu viele Versuche. Bitte warte kurz.';
const rateLimitAuth = makeRateLimit(10, RATE_WINDOW_MS, undefined, AUTH_MSG);
const usernameKey = (req) => {
  const name = req.body?.username;
  return typeof name === 'string' && name ? `user:${name.trim().toLowerCase().slice(0, 60)}` : null;
};
const rateLimitAuthUser = makeRateLimit(20, RATE_WINDOW_MS, usernameKey, AUTH_MSG);
// Höchstens 20 neue Accounts je Client-IP und Tag (CT-N9; großzügig für Schulen/NAT)
const rateLimitRegisterDaily = makeRateLimit(20, 24 * 60 * 60 * 1000, undefined, 'Zu viele neue Accounts von dieser Adresse. Bitte morgen erneut versuchen.');

router.post('/register', rateLimitAuth, rateLimitRegisterDaily, async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: 'Name und Passwort erforderlich.' });
  }
  if (typeof username !== 'string' || username.length < 3 || username.length > 30) {
    return res.status(400).json({ error: 'Name muss 3–30 Zeichen lang sein.' });
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(username)) {
    return res.status(400).json({ error: 'Nur Buchstaben, Zahlen, - und _ erlaubt.' });
  }
  const usernamePolicyError = validateUsernamePolicy(username);
  if (usernamePolicyError) {
    return res.status(400).json({ error: usernamePolicyError });
  }
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH || password.length > 200) {
    return res.status(400).json({ error: `Passwort muss ${MIN_PASSWORD_LENGTH}–200 Zeichen lang sein.` });
  }

  try {
    db.get('SELECT id FROM users WHERE username = ?', [username], async (err, row) => {
      if (err) return res.status(500).json({ error: 'Database error' });
      if (row) return res.status(400).json({ error: 'Name bereits vergeben.' });

      const passwordHash = await bcrypt.hash(password, 10);
      db.run('INSERT INTO users (username, password_hash) VALUES (?, ?)', [username, passwordHash], function (err) {
        if (err) return res.status(500).json({ error: 'Registrierung fehlgeschlagen.' });
        res.status(201).json({ message: 'Account erstellt.', userId: this.lastID });
      });
    });
  } catch (err) {
    res.status(500).json({ error: 'Interner Fehler.' });
  }
});

router.post('/login', rateLimitAuth, rateLimitAuthUser, (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: 'Name und Passwort erforderlich.' });
  }
  if (typeof username !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Ungültige Eingabe.' });
  }

  db.get('SELECT * FROM users WHERE username = ?', [username], async (err, user) => {
    if (err) return res.status(500).json({ error: 'Database error' });
    if (!user) return res.status(401).json({ error: 'Ungültige Anmeldedaten.' });

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) return res.status(401).json({ error: 'Ungültige Anmeldedaten.' });

    const token = signToken(user);

    res.json({
      message: 'Login erfolgreich.',
      token,
      userId: user.id,
      username: user.username,
      account: { flagged: Boolean(user.flagged), flagReason: user.flag_reason || '', isAdmin: isAdminRow(user) }
    });
  });
});

// Abmelden widerruft serverseitig alle Tokens dieses Kontos (token_version + 1, atomar in einem UPDATE).
// Fix-Welle 2, Fund 7: Ein abgegriffenes Token gilt nach dem Logout nicht mehr bis zum Ablauf weiter.
router.post('/logout', requireAuth, (req, res) => {
  db.run('UPDATE users SET token_version = COALESCE(token_version, 0) + 1 WHERE id = ?', [req.user.id], function (err) {
    if (err) return res.status(500).json({ error: 'Database error' });
    res.json({ ok: true });
  });
});

module.exports = router;
module.exports.MIN_PASSWORD_LENGTH = MIN_PASSWORD_LENGTH;
