// Namensregeln für Registrierung und Admin-Umbenennung (vorher doppelt in routes/auth.js und routes/game.js).
// Rollen-Namen (ADMIN_USERNAME, MODERATOR_USERNAMES) sind zusätzlich reserviert: Ein Name verleiht keine Rechte
// mehr (Admin = users.is_admin, lib/admin.js), soll aber auch nicht von Fremden belegt werden (Fix-Welle 2, Fund 3).
const { roleNames } = require('./admin');

const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'moderator',
  'mod',
  'support',
  'system',
  'root',
  'owner',
  'staff',
  'devtycoon',
  'codetyc',
  'astraforge',
  'dominik'
]);

const BLOCKED_USERNAME_KEYWORDS = [
  'hitler',
  'nazi',
  'nsdap',
  'kkk',
  'terror',
  'isis',
  'rape',
  'rapist',
  'pedo',
  'paedo',
  'pedophile',
  'pedophil',
  'childporn',
  'porn',
  'sex',
  'fuck',
  'shit',
  'bitch',
  'bastard',
  'cunt',
  'asshole',
  'whore',
  'slut',
  'arsch',
  'scheisse',
  'scheiße',
  'fick',
  'fotze',
  'hure',
  'wichser',
  'spast',
  'hurensohn',
  'kanake',
  'nigger',
  'nigga',
  'faggot',
  'retard',
  'suicide',
  'murder'
];

function normalizeUsernameForPolicy(username) {
  return username
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[@]/g, 'a')
    .replace(/[4]/g, 'a')
    .replace(/[3]/g, 'e')
    .replace(/[1!|]/g, 'i')
    .replace(/[0]/g, 'o')
    .replace(/[5$]/g, 's')
    .replace(/[7]/g, 't')
    .replace(/[^a-z0-9]/g, '');
}

function isReservedName(username) {
  const normalized = normalizeUsernameForPolicy(username);
  if (RESERVED_USERNAMES.has(normalized)) return true;
  return roleNames().some((name) => normalizeUsernameForPolicy(name) === normalized);
}

// Nur Inhaltsregeln (reserviert, gesperrte Wörter)
function validateUsernamePolicy(username) {
  const normalized = normalizeUsernameForPolicy(username);
  if (isReservedName(username)) {
    return 'Dieser Name ist reserviert.';
  }
  if (BLOCKED_USERNAME_KEYWORDS.some((word) => normalized.includes(normalizeUsernameForPolicy(word)))) {
    return 'Dieser Name ist nicht erlaubt.';
  }
  return null;
}

// Länge, Zeichen und Inhaltsregeln
function validateUsername(username) {
  if (typeof username !== 'string' || username.length < 3 || username.length > 30) {
    return 'Name muss 3–30 Zeichen lang sein.';
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(username)) {
    return 'Nur Buchstaben, Zahlen, - und _ erlaubt.';
  }
  return validateUsernamePolicy(username);
}

module.exports = { normalizeUsernameForPolicy, isReservedName, validateUsernamePolicy, validateUsername };
