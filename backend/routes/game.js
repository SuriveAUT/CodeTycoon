const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const { isAdminRow } = require('../lib/admin');
const { accountView } = require('../lib/account');
const { validateUsername } = require('../lib/usernamePolicy');
const { recordWeekly } = require('../lib/community');
const { setSavedHoldings } = require('../lib/stockMarket');
const { requireAuth } = require('../lib/auth');
const { makeRateLimit } = require('../lib/rateLimit');
const { validateSave, sanitizeSave } = require('../lib/saveValidation');
const { MIN_PASSWORD_LENGTH } = require('./auth');

// Spielstände sind ~30–80 KB groß; 512 KB lassen Luft, begrenzen aber die DB-Belegung je Account (CT-N9)
const MAX_SAVE_BYTES = 512 * 1024;

// Max ~30 prestiges per real hour (generous — early game is fast)
const MAX_PRESTIGE_PER_MS = 30 / (60 * 60 * 1000);


// Per-user save cooldown (8s)
const saveLastAt = new Map();
setInterval(() => {
  const cutoff = Date.now() - 20000;
  for (const [id, ts] of saveLastAt.entries()) if (ts < cutoff) saveLastAt.delete(id);
}, 60000).unref();

const limitPublic = makeRateLimit(30, 60 * 1000);
const limitSave   = makeRateLimit(20, 60 * 1000);

// ── Auth ───────────────────────────────────────────────────────────────────
const authenticateToken = requireAuth;

const requireAdmin = (req, res, next) => {
  if (!req.user || !req.user.isAdmin) {
    return res.status(403).json({ error: 'Kein Zugriff.' });
  }
  next();
};


// Ziel-Account einer Admin-Aktion laden; Admin-Konten (users.is_admin / ADMIN_USER_ID) sind geschützt – unabhängig
// davon, wie sie heißen (Fix-Welle 2, Fund 3)
function withNonAdminTarget(username, res, adminError, next) {
  db.get('SELECT id, is_admin FROM users WHERE username = ?', [username], (err, row) => {
    if (err) return res.status(500).json({ error: 'DB error' });
    if (!row) return res.status(404).json({ error: 'User nicht gefunden.' });
    if (isAdminRow(row)) return res.status(400).json({ error: adminError });
    next(row);
  });
}

// ── Anti-cheat checks (flag, don't block legitimate users) ─────────────────
function runAntiCheatChecks(gameData, row, serverNow) {
  const flags = [];
  const clientLastSave  = Number(gameData.stats?.lastSave || 0);
  const serverLastSave  = Number(row.server_last_save_at || 0);
  const prevPrestige    = Number(row.prestige_score || 0);
  const newPrestige     = Number(gameData.stats?.prestigeCount || 0);

  // 1. Offline time forgery: client claims more elapsed time than server observed
  if (serverLastSave > 0) {
    const serverElapsed = serverNow - serverLastSave;           // real ms since last save
    const clientClaimed = serverNow - clientLastSave;           // ms client claims since last save
    const grace = Math.max(600_000, serverElapsed * 0.15);     // 10min or 15% buffer
    if (clientClaimed > serverElapsed + grace) {
      flags.push(`Offline-Zeit gefälscht: server=${Math.round(serverElapsed/60000)}min, client=${Math.round(clientClaimed/60000)}min`);
    }
  }

  // 2. Client timestamp in the future
  if (clientLastSave > serverNow + 300_000) {
    flags.push(`lastSave liegt in der Zukunft: ${new Date(clientLastSave).toISOString()}`);
  }

  // 3. Prestige jumped impossibly fast
  if (serverLastSave > 0 && newPrestige > prevPrestige) {
    const serverElapsed = serverNow - serverLastSave;
    const maxAllowed = prevPrestige + Math.max(5, Math.ceil(serverElapsed * MAX_PRESTIGE_PER_MS));
    if (newPrestige > maxAllowed) {
      flags.push(`Prestige-Sprung: ${prevPrestige} → ${newPrestige}, max erlaubt: ${maxAllowed}`);
    }
  }

  // 4. XP ohne Refactor (Fix-Welle 2, Fund 11): stats.xpEarned steigt im Spiel nur in doPrestigeReset, zusammen mit
  //    prestigeCount + 1. Steigen die XP gegenüber dem letzten Server-Stand ohne neuen Refactor, ist der Wert
  //    gesetzt. Nur mit vorhandenem Server-Wert (Alt-Saves ohne xp_earned werden beim ersten Save migriert).
  const prevXp = Number(row.xp_earned || 0);
  const newXp = Number(gameData.stats?.xpEarned);
  if (serverLastSave > 0 && prevXp > 0 && Number.isFinite(newXp) && newPrestige <= prevPrestige
      && newXp > prevXp * (1 + 1e-9) + 1) {
    flags.push(`XP ohne Refactor: ${prevXp} → ${newXp} bei ${newPrestige} Refactors`);
  }

  return flags;
}

// stats.lastSave muss ein gültiger Zeitpunkt in [2020-01-01, jetzt + 5 min] sein (Fix-Welle 5, B5). Sonst 400 –
// ungültige Werte erreichen weder die Anti-Cheat-Prüfung noch den DB-Callback.
const LAST_SAVE_MIN = Date.UTC(2020, 0, 1);
const LAST_SAVE_MAX_AHEAD_MS = 5 * 60 * 1000;
function lastSaveError(gameData, serverNow) {
  const value = gameData?.stats?.lastSave;
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'stats.lastSave fehlt oder ist keine Zahl.';
  if (value < LAST_SAVE_MIN || value > serverNow + LAST_SAVE_MAX_AHEAD_MS) return 'stats.lastSave liegt außerhalb des erlaubten Zeitraums.';
  return null;
}

// ── Routes ─────────────────────────────────────────────────────────────────

// Gespeicherten Spielstand lesen; beschädigtes Alt-JSON wirft nicht, sondern liefert { corrupt: true }
function parseStoredSave(text) {
  if (!text) return { gameData: null, corrupt: false };
  try {
    return { gameData: JSON.parse(text), corrupt: false };
  } catch (e) {
    return { gameData: null, corrupt: true };
  }
}

// baseRevision: Revision des Cloud-Stands, auf dem der Client aufbaut (0 = noch kein Cloud-Stand)
function parseBaseRevision(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// Compare-and-Swap (Fix-Welle 6): Ein Save gelingt nur, wenn baseRevision der aktuellen Revision entspricht. Das
// UPDATE prüft und erhöht die Revision in EINEM Statement; sonst 409 mit dem aktuellen Cloud-Stand.
router.post('/save', authenticateToken, limitSave, (req, res) => {
  const userId   = req.user.id;

  if (!req.body.gameData) return res.status(400).json({ error: 'Game data missing' });
  const baseRevision = parseBaseRevision(req.body.baseRevision);
  if (baseRevision === null) {
    return res.status(400).json({ error: 'baseRevision fehlt oder ist ungültig – bitte die Seite neu laden.', code: 'base-revision-missing' });
  }


  const validationError = validateSave(req.body.gameData);
  if (validationError) return res.status(400).json({ error: validationError });
  // Nur bekannte Felder speichern (CT-N1): unbekannte Schlüssel werden verworfen, null in Zahlenfeldern → 0
  const gameData = sanitizeSave(req.body.gameData);
  const lastSaveProblem = lastSaveError(gameData, Date.now());
  if (lastSaveProblem) return res.status(400).json({ error: lastSaveProblem });

  const gameDataStr = JSON.stringify(gameData);
  if (Buffer.byteLength(gameDataStr, 'utf8') > MAX_SAVE_BYTES)
    return res.status(413).json({ error: 'Save-Datei zu groß.' });

  // Fetch current row for anti-cheat comparison
  db.get('SELECT username, server_last_save_at, prestige_score, xp_earned, flagged, flag_reason, save_version, save_revision FROM users WHERE id = ?', [userId], (err, row) => {
    try {
      handleSaveRow(err, row);
    } catch (e) {
      console.error('[Save] Fehler:', e.message);
      if (!res.headersSent) res.status(500).json({ error: 'Failed to save game' });
    }
  });

  function handleSaveRow(err, row) {
    if (err) return res.status(500).json({ error: 'DB error' });
    if (!row) return res.status(404).json({ error: 'User nicht gefunden.' });
    // Veraltete Revision sofort melden (auch innerhalb des Mindestabstands); entschieden wird im UPDATE
    if (row.save_revision !== baseRevision) return sendConflict();
    // Mindestabstand 8 s zwischen erfolgreichen Saves; abgelehnte Saves (400, 409) zählen nicht
    const lastAt = saveLastAt.get(userId) || 0;
    if (Date.now() - lastAt < 8000) return sendThrottled();

    // Ein veralteter Tab (älteres Save-Format) darf einen neueren Spielstand nicht überschreiben
    const saveVersion = Number(gameData.version) || 0;
    if (saveVersion < (row.save_version || 0)) {
      return res.status(409).json({ error: 'Veraltete Spielversion – bitte die Seite neu laden.', code: 'outdated-client' });
    }
    const xpEarned = Number.isFinite(gameData.stats?.xpEarned) ? gameData.stats.xpEarned : null;

    const serverNow  = Date.now();
    const flags      = runAntiCheatChecks(gameData, row, serverNow);
    const prestige   = gameData.stats?.prestigeCount || 0;
    const scrap      = gameData.stats?.total?.scrap  || 0;

    const shouldFlag = flags.length > 0;
    const reason     = flags.join(' | ');

    // Only escalate flag — never auto-unflag (admin must do that)
    const newFlagged = shouldFlag ? 1 : (row.flagged || 0);
    const newReason  = shouldFlag ? reason : (row.flag_reason || '');

    db.run(
      `UPDATE users
       SET game_save = ?, prestige_score = ?, total_scrap = ?,
           server_last_save_at = ?, flagged = ?, flag_reason = ?,
           xp_earned = COALESCE(?, xp_earned), save_version = ?,
           save_revision = save_revision + 1
       WHERE id = ? AND save_revision = ?`,
      [gameDataStr, prestige, scrap, serverNow, newFlagged, newReason, xpEarned, saveVersion, userId, baseRevision],
      function(err2) {
        if (err2) return res.status(500).json({ error: 'Failed to save game' });
        if (this.changes !== 1) return sendConflict();
        saveLastAt.set(userId, Date.now());
        res.json({
          message: 'Game saved successfully',
          revision: baseRevision + 1,
          account: accountView({ id: userId, username: row.username, flagged: newFlagged, flag_reason: newReason }, req.user.isAdmin)
        });
        // Börsen-Depot für die Verkaufsprüfung (lib/stockMarket.js, Fund 9) auf den gespeicherten Stand setzen
        setSavedHoldings(userId, gameData.stocks);
        // Wochenwertung fortschreiben (lib/community.js) – nach der Antwort, ein Fehler hier kostet keinen Save
        recordWeekly(userId, gameData, serverNow).catch(e => console.error('[Woche] recordWeekly:', e.message));
      }
    );
  }

  // Mindestabstand greift: hat ein paralleler Save die Revision inzwischen erhöht, ist das ein Konflikt (409), kein 429
  function sendThrottled() {
    db.get('SELECT save_revision FROM users WHERE id = ?', [userId], (err3, current) => {
      if (!err3 && current && current.save_revision !== baseRevision) return sendConflict();
      res.status(429).json({ error: 'Speichert zu schnell.' });
    });
  }

  // Revision passt nicht: nichts geschrieben. Der Client bekommt den aktuellen Cloud-Stand für den Konfliktdialog.
  function sendConflict() {
    db.get('SELECT game_save, save_revision FROM users WHERE id = ?', [userId], (err3, current) => {
      if (err3) return res.status(500).json({ error: 'DB error' });
      if (!current) return res.status(404).json({ error: 'User nicht gefunden.' });
      const { gameData: cloud, corrupt } = parseStoredSave(current.game_save);
      res.status(409).json({
        error: 'Der Cloud-Stand wurde inzwischen woanders geändert.',
        code: 'revision-conflict',
        revision: current.save_revision,
        gameData: cloud,
        corrupt,
      });
    });
  }
});

router.get('/load', authenticateToken, (req, res) => {
  db.get('SELECT id, username, game_save, save_revision, flagged, flag_reason FROM users WHERE id = ?', [req.user.id], (err, row) => {
    if (err) return res.status(500).json({ error: 'Database error' });
    if (!row) return res.status(404).json({ error: 'User nicht gefunden.' });
    const account = accountView(row, req.user.isAdmin);
    const revision = row.save_revision;
    if (!row.game_save) return res.json({ gameData: null, revision, account, message: 'No save found' });
    // Beschädigtes Alt-JSON: 500 statt Absturz des Prozesses (der Callback läuft außerhalb von Express)
    const { gameData, corrupt } = parseStoredSave(row.game_save);
    if (corrupt) {
      console.error(`[Load] Spielstand von Konto ${row.id} ist kein gültiges JSON.`);
      return res.status(500).json({ error: 'Der Cloud-Spielstand ist beschädigt.', code: 'save-corrupt' });
    }
    res.json({ gameData, revision, account });
  });
});

router.get('/status', authenticateToken, (req, res) => {
  db.get('SELECT id, username, flagged, flag_reason FROM users WHERE id = ?', [req.user.id], (err, row) => {
    if (err) return res.status(500).json({ error: 'Database error' });
    if (!row) return res.status(404).json({ error: 'User nicht gefunden.' });
    res.json(accountView(row, req.user.isAdmin));
  });
});

// Leaderboard — excludes flagged users
router.get('/leaderboard', limitPublic, (req, res) => {
  db.all(
    `SELECT username, prestige_score, total_scrap, xp_earned,
            (SELECT COUNT(*) FROM weekly_awards a WHERE a.user_id = users.id) AS badges
     FROM users WHERE flagged = 0
     ORDER BY xp_earned DESC, total_scrap DESC LIMIT 100`,
    [],
    (err, rows) => {
      if (err) return res.status(500).json({ error: 'Database error fetching leaderboard' });
      res.json(rows);
    }
  );
});

router.get('/profile/:username', limitPublic, (req, res) => {
  db.get('SELECT username, prestige_score, total_scrap, game_save FROM users WHERE username = ?', [req.params.username], (err, row) => {
    if (err) return res.status(500).json({ error: 'Database error' });
    if (!row) return res.status(404).json({ error: 'User not found' });
    let s = {};
    try { s = row.game_save ? JSON.parse(row.game_save) : {}; } catch (e) {}
    // Nur Zahlen ausliefern – ältere Saves wurden nicht streng geprüft (CT-N1)
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
    const len = (v) => (Array.isArray(v) ? v.length : 0);
    res.json({
      username: row.username,
      prestige: num(row.prestige_score),
      totalScrap: num(row.total_scrap),
      lifetime: num(s.stats?.lifetime),
      projects: num(s.stats?.projectsBuilt),
      expeditions: num(s.stats?.expeditionsDone),
      artifacts: len(s.artifacts),
      colonies: len(s.colonies)
    });
  });
});

// ── Admin endpoints (only Dominik) ────────────────────────────────────────

// List all flagged users
router.get('/admin/flagged', authenticateToken, requireAdmin, (req, res) => {
  db.all(
    `SELECT id, username, prestige_score, total_scrap, flagged, flag_reason, created_at
     FROM users WHERE flagged = 1 ORDER BY created_at DESC`,
    [],
    (err, rows) => {
      if (err) return res.status(500).json({ error: 'DB error' });
      res.json(rows);
    }
  );
});

// Unflag a user (clear them for leaderboard)
router.post('/admin/unflag/:username', authenticateToken, requireAdmin, (req, res) => {
  db.run(
    `UPDATE users SET flagged = 0, flag_reason = '' WHERE username = ?`,
    [req.params.username],
    function(err) {
      if (err) return res.status(500).json({ error: 'DB error' });
      if (this.changes === 0) return res.status(404).json({ error: 'User nicht gefunden.' });
      res.json({ ok: true, message: `${req.params.username} entflaggt.` });
    }
  );
});

// Manually flag a user
router.post('/admin/flag/:username', authenticateToken, requireAdmin, (req, res) => {
  const reason = req.body.reason || 'Manuell geflaggt von Admin';
  db.run(
    `UPDATE users SET flagged = 1, flag_reason = ? WHERE username = ?`,
    [reason, req.params.username],
    function(err) {
      if (err) return res.status(500).json({ error: 'DB error' });
      if (this.changes === 0) return res.status(404).json({ error: 'User nicht gefunden.' });
      res.json({ ok: true, message: `${req.params.username} geflaggt.` });
    }
  );
});

// Rename a user account
router.patch('/admin/user/:username/rename', authenticateToken, requireAdmin, (req, res) => {
  const oldUsername = req.params.username;
  const newUsername = String(req.body?.newUsername || '').trim();

  // Rollen-Namen (ADMIN_USERNAME, MODERATOR_USERNAMES) sind über validateUsername reserviert
  const validationError = validateUsername(newUsername);
  if (validationError) return res.status(400).json({ error: validationError });
  if (oldUsername === newUsername) return res.status(400).json({ error: 'Alter und neuer Name sind identisch.' });

  withNonAdminTarget(oldUsername, res, 'Admin-Account kann nicht umbenannt werden.', () => db.serialize(() => {
    db.run('BEGIN IMMEDIATE', (beginErr) => {
      if (beginErr) return res.status(500).json({ error: 'DB error' });

      const rollback = (status, error) => {
        db.run('ROLLBACK', () => res.status(status).json({ error }));
      };

      db.run(
        'UPDATE users SET username = ? WHERE username = ?',
        [newUsername, oldUsername],
        function(userErr) {
          if (userErr) {
            const isConflict = userErr.code === 'SQLITE_CONSTRAINT';
            return rollback(isConflict ? 400 : 500, isConflict ? 'Name bereits vergeben.' : 'DB error');
          }
          if (this.changes === 0) return rollback(404, 'User nicht gefunden.');

          db.run('UPDATE chat_messages SET username = ? WHERE username = ?', [newUsername, oldUsername], (chatErr) => {
            if (chatErr) return rollback(500, 'DB error');

            db.run('COMMIT', (commitErr) => {
              if (commitErr) return rollback(500, 'DB error');
              res.json({ ok: true, message: `${oldUsername} in ${newUsername} umbenannt.` });
            });
          });
        }
      );
    });
  }));
});

// Get full user data (admin)
router.get('/admin/user/:username/data', authenticateToken, requireAdmin, (req, res) => {
  db.get(
    'SELECT id, username, prestige_score, total_scrap, flagged, flag_reason, game_save, created_at FROM users WHERE username = ?',
    [req.params.username],
    (err, row) => {
      if (err) return res.status(500).json({ error: 'DB error' });
      if (!row) return res.status(404).json({ error: 'User nicht gefunden.' });
      res.json(row);
    }
  );
});

// Update user data fields (admin) — partial updates, all fields optional
router.patch('/admin/user/:username/data', authenticateToken, requireAdmin, async (req, res) => {
  const username = req.params.username;
  const { prestige_score, total_scrap, flagged, flag_reason, game_save, new_password } = req.body;

  const updates = [];
  const params = [];

  if (prestige_score !== undefined) {
    const ps = Number(prestige_score);
    if (!isFinite(ps) || ps < 0) return res.status(400).json({ error: 'Ungültiger Prestige-Wert.' });
    updates.push('prestige_score = ?');
    params.push(Math.floor(ps));
  }
  if (total_scrap !== undefined) {
    const ts = Number(total_scrap);
    if (!isFinite(ts) || ts < 0) return res.status(400).json({ error: 'Ungültiger Scrap-Wert.' });
    updates.push('total_scrap = ?');
    params.push(ts);
  }
  if (flagged !== undefined) {
    updates.push('flagged = ?');
    params.push(flagged ? 1 : 0);
  }
  if (flag_reason !== undefined) {
    updates.push('flag_reason = ?');
    params.push(String(flag_reason));
  }
  if (game_save !== undefined) {
    let parsed;
    try {
      parsed = typeof game_save === 'string' ? JSON.parse(game_save) : game_save;
    } catch (e) {
      return res.status(400).json({ error: 'Ungültiges JSON im game_save.' });
    }
    const saveError = validateSave(parsed);
    if (saveError) return res.status(400).json({ error: saveError });
    const saveStr = JSON.stringify(sanitizeSave(parsed));
    if (Buffer.byteLength(saveStr, 'utf8') > MAX_SAVE_BYTES)
      return res.status(413).json({ error: 'Save-Datei zu groß.' });
    updates.push('game_save = ?');
    params.push(saveStr);
    // Admin-Änderung ist eine neue Revision: offene Clients bekommen beim nächsten Save einen Konflikt statt sie zu überschreiben
    updates.push('save_revision = save_revision + 1');
  }
  if (new_password) {
    if (typeof new_password !== 'string' || new_password.length < MIN_PASSWORD_LENGTH || new_password.length > 200)
      return res.status(400).json({ error: `Passwort muss ${MIN_PASSWORD_LENGTH}–200 Zeichen lang sein.` });
    const hash = await bcrypt.hash(new_password, 10);
    updates.push('password_hash = ?');
    params.push(hash);
    // Alle bestehenden Sitzungen des Accounts ungültig machen (CT-N8)
    updates.push('token_version = COALESCE(token_version, 0) + 1');
  }

  if (updates.length === 0) return res.status(400).json({ error: 'Keine Felder zum Aktualisieren.' });

  params.push(username);
  db.run(
    `UPDATE users SET ${updates.join(', ')} WHERE username = ?`,
    params,
    function (err) {
      if (err) return res.status(500).json({ error: 'DB error' });
      if (this.changes === 0) return res.status(404).json({ error: 'User nicht gefunden.' });
      res.json({ ok: true, message: `${username} aktualisiert.` });
    }
  );
});

// Delete a user account
router.delete('/admin/user/:username', authenticateToken, requireAdmin, (req, res) => {
  const username = req.params.username;
  withNonAdminTarget(username, res, 'Admin-Account kann nicht gelöscht werden.', () => db.serialize(() => {
    db.run('DELETE FROM chat_messages WHERE username = ?', [username], (chatErr) => {
      if (chatErr) return res.status(500).json({ error: 'DB error' });

      db.run('DELETE FROM users WHERE username = ?', [username], function(err) {
        if (err) return res.status(500).json({ error: 'DB error' });
        if (this.changes === 0) return res.status(404).json({ error: 'User nicht gefunden.' });
        res.json({ ok: true, message: `${username} gelöscht.` });
      });
    });
  }));
});

module.exports = router;
