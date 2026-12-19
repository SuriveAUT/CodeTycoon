const sqlite3 = require('sqlite3').verbose();
const path = require('path');

// DB_PATH: eigene Datei (z. B. für Tests); Standard backend/database.sqlite
const dbPath = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.resolve(__dirname, 'database.sqlite');

// db.ready erfüllt sich, sobald alle Tabellen und Spalten angelegt sind. Die Statements laufen serialisiert,
// damit ALTER TABLE nie vor CREATE TABLE ausgeführt wird (früher der Startup-Race bei einer neuen DB).
let resolveReady;
let rejectReady;
const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });

// Nachträglich ergänzte Spalten der users-Tabelle (ALTER TABLE ... ADD COLUMN)
const ADDED_COLUMNS = [
    'server_last_save_at INTEGER DEFAULT 0',
    'flagged INTEGER DEFAULT 0',
    'flag_reason TEXT DEFAULT ""',
    // Rangliste nach verdienten XP; Save-Format-Version gegen veraltete Tabs
    'xp_earned REAL DEFAULT 0',
    'save_version INTEGER DEFAULT 0',
    // Sitzungen widerrufen (lib/auth.js): Version im Token muss passen; Chat-Sperre getrennt vom Anti-Cheat-Flag
    'token_version INTEGER DEFAULT 0',
    'chat_banned INTEGER DEFAULT 0',
    // Admin-Recht hängt an der Konto-ID, gesetzt nur per scripts/provision-admin.js (Fix-Welle 2, Fund 3)
    'is_admin INTEGER NOT NULL DEFAULT 0',
    // Revision des Cloud-Spielstands für Compare-and-Swap (Fix-Welle 6): jeder erfolgreiche Save erhöht sie um 1
    'save_revision INTEGER NOT NULL DEFAULT 0',
];

// Spalten, ohne die der Server nicht laufen darf (Prüfung vor app.listen in server.js)
const REQUIRED_SCHEMA = {
    users: ['id', 'username', 'password_hash', 'game_save', 'prestige_score', 'total_scrap', 'created_at',
        ...ADDED_COLUMNS.map(c => c.split(' ')[0])],
    chat_messages: ['id', 'username', 'message', 'created_at'],
    stock_market: ['stock_id', 'price', 'history', 'buy_volume', 'sell_volume', 'last_updated'],
    weekly_stats: ['week_id', 'user_id', 'xp_start', 'xp_now', 'lab_start', 'lab_now', 'slot_ms', 'slots', 'last_at', 'sprint_best'],
    weekly_awards: ['week_id', 'category', 'user_id', 'value'],
    weeks_closed: ['week_id', 'closed_at'],
    community_projects: ['id', 'def_index', 'name', 'description', 'goal', 'milestones_announced', 'started_at', 'completed_at'],
    community_contributions: ['id', 'project_id', 'user_id', 'type', 'request_id', 'created_at'],
    community_quota: ['user_id', 'balance', 'day'],
};

const isDuplicateColumn = (err) => /duplicate column name/i.test(String(err && err.message));

// Prüft, ob alle erwarteten Tabellen und Spalten existieren; lehnt mit Liste der fehlenden ab
function verifySchema(conn, required = REQUIRED_SCHEMA) {
    const tables = Object.entries(required);
    return Promise.all(tables.map(([table, columns]) => new Promise((resolve, reject) => {
        conn.all(`PRAGMA table_info(${table})`, (err, rows) => {
            if (err) return reject(err);
            const have = new Set((rows || []).map(r => r.name));
            resolve(columns.filter(c => !have.has(c)).map(c => `${table}.${c}`));
        });
    }))).then((missing) => {
        const flat = missing.flat();
        if (flat.length) throw new Error(`DB-Schema unvollständig, es fehlen: ${flat.join(', ')}`);
    });
}

const migrationErrors = [];
// Callback für CREATE-Statements: Fehler sammeln statt nur loggen
const track = (label) => (err) => {
    if (err) migrationErrors.push(`${label}: ${err.message}`);
};

const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('Error opening database', err.message);
        rejectReady(err);
        return;
    }
    console.log('Connected to the SQLite database.');

    db.serialize(() => {
        // Create users table if it doesn't exist
        db.run(`CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            game_save TEXT,
            prestige_score INTEGER DEFAULT 0,
            total_scrap REAL DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`, track('users'));

        // Spalten nachrüsten (mehrfach ausführbar). Nur "duplicate column name" ist erwartet; jeder andere Fehler
        // (Platte voll, nur lesbar, kaputte DB) bricht den Start ab (Fix-Welle 2, Fund 8).
        for (const column of ADDED_COLUMNS) addColumn('users', column);
        // Bestandsdaten (Fix-Welle 6): ein vorhandener Spielstand ohne Revision bekommt Revision 1. Mehrfach
        // ausführbar – Revision 0 mit Spielstand entsteht nur aus der Zeit vor der Revision.
        db.run('UPDATE users SET save_revision = 1 WHERE save_revision = 0 AND game_save IS NOT NULL', track('users.save_revision'));

        db.run(`CREATE TABLE IF NOT EXISTS chat_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            message TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`, track('chat_messages'));

        db.run(`CREATE TABLE IF NOT EXISTS stock_market (
            stock_id TEXT PRIMARY KEY,
            price REAL NOT NULL,
            history TEXT NOT NULL DEFAULT '[]',
            buy_volume REAL DEFAULT 0,
            sell_volume REAL DEFAULT 0,
            last_updated INTEGER NOT NULL DEFAULT 0
        )`, track('stock_market'));

        // Wochenwertung (lib/community.js): Werte je Woche und Spieler, vergebene Abzeichen, abgeschlossene Wochen
        db.run(`CREATE TABLE IF NOT EXISTS weekly_stats (
            week_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            xp_start REAL NOT NULL,
            xp_now REAL NOT NULL,
            lab_start REAL NOT NULL,
            lab_now REAL NOT NULL,
            slot_ms REAL NOT NULL DEFAULT 0,
            slots INTEGER NOT NULL DEFAULT 1,
            last_at INTEGER NOT NULL,
            sprint_best REAL NOT NULL DEFAULT 0,
            PRIMARY KEY (week_id, user_id)
        )`, track('weekly_stats'));
        db.run(`CREATE TABLE IF NOT EXISTS weekly_awards (
            week_id TEXT NOT NULL,
            category TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            value REAL NOT NULL,
            PRIMARY KEY (week_id, category, user_id)
        )`, track('weekly_awards'));
        db.run('CREATE TABLE IF NOT EXISTS weeks_closed (week_id TEXT PRIMARY KEY, closed_at INTEGER NOT NULL)', track('weeks_closed'));

        // Open-Source-Projekt: Projektkette, gebuchte Pakete (request_id macht Wiederholungen idempotent), Kontingent
        db.run(`CREATE TABLE IF NOT EXISTS community_projects (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            def_index INTEGER NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL,
            goal INTEGER NOT NULL,
            milestones_announced INTEGER NOT NULL DEFAULT 0,
            started_at INTEGER NOT NULL,
            completed_at INTEGER
        )`, track('community_projects'));
        db.run(`CREATE TABLE IF NOT EXISTS community_contributions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            type TEXT NOT NULL,
            request_id TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL
        )`, track('community_contributions'));
        db.run('CREATE INDEX IF NOT EXISTS idx_contrib_project ON community_contributions(project_id, user_id)', track('idx_contrib_project'));
        db.run('CREATE TABLE IF NOT EXISTS community_quota (user_id INTEGER PRIMARY KEY, balance INTEGER NOT NULL, day TEXT NOT NULL)', track('community_quota'));

        // Erst nach allen Statements: Fehler melden oder Schema gegen die erwarteten Spalten prüfen
        db.get('SELECT 1', (readyErr) => {
            if (readyErr) return rejectReady(readyErr);
            if (migrationErrors.length) {
                return rejectReady(new Error(`DB-Migration fehlgeschlagen: ${migrationErrors.join('; ')}`));
            }
            verifySchema(db).then(resolveReady, rejectReady);
        });
    });
});

function addColumn(table, definition) {
    db.run(`ALTER TABLE ${table} ADD COLUMN ${definition}`, (err) => {
        if (err && !isDuplicateColumn(err)) migrationErrors.push(`${table}.${definition.split(' ')[0]}: ${err.message}`);
    });
}

db.ready = ready;
db.verifySchema = verifySchema;
db.REQUIRED_SCHEMA = REQUIRED_SCHEMA;
db.isDuplicateColumn = isDuplicateColumn;

module.exports = db;
