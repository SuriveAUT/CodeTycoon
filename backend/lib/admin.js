// Admin-Recht (Fix-Welle 2, Fund 3): hängt an der unveränderlichen Konto-ID, nie am Namen.
//
// Quellen, beide nur durch den Betreiber setzbar:
//   1. users.is_admin = 1 – gesetzt per `node backend/scripts/provision-admin.js --id <ID>` (empfohlen)
//   2. ADMIN_USER_ID=<ID> in der Umgebung (z. B. für Container ohne Shell-Zugriff)
// Ohne beides ist niemand Admin (fail closed). Wer sich unter dem Namen aus ADMIN_USERNAME registriert, bekommt
// keine Rechte; der Name (und MODERATOR_USERNAMES) ist zusätzlich bei Registrierung/Umbenennung reserviert.

function parseUserId(raw) {
  const text = String(raw ?? '').trim();
  if (!/^[1-9]\d{0,15}$/.test(text)) return null;
  return Number(text);
}

function adminUserIdFromEnv(env = process.env) {
  return parseUserId(env.ADMIN_USER_ID);
}

// row: Datensatz aus users mit id und is_admin
function isAdminRow(row, env = process.env) {
  if (!row) return false;
  if (Number(row.is_admin) === 1) return true;
  const envId = adminUserIdFromEnv(env);
  return envId !== null && Number(row.id) === envId;
}

// Namen, die für Rollen vorgesehen sind und daher nicht frei registriert werden dürfen
function roleNames(env = process.env) {
  const names = [env.ADMIN_USERNAME, ...String(env.MODERATOR_USERNAMES || '').split(',')];
  return names.map((name) => String(name || '').trim()).filter(Boolean);
}

module.exports = { isAdminRow, roleNames, parseUserId, adminUserIdFromEnv };
