// Einheitliches Konto-Format für alle Antworten (Login, Save, Load, Status – Fix-Welle 3, Fund 6).
// Der Client übernimmt die Felder 1:1 (src/lib/api-client.js _setAccountStatus); fehlt eines, würde er z. B. die
// Admin-Ansicht abschalten.
function accountView(row, isAdmin) {
  return {
    id: row.id,
    username: row.username,
    flagged: Boolean(row.flagged),
    flagReason: row.flag_reason || '',
    isAdmin: Boolean(isAdmin),
  };
}

const ACCOUNT_FIELDS = Object.freeze(['id', 'username', 'flagged', 'flagReason', 'isAdmin']);

module.exports = { accountView, ACCOUNT_FIELDS };
