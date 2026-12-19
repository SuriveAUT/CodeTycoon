// Load .env first: route modules read env vars (ADMIN_USERNAME, MODERATOR_USERNAMES) when required.
require('dotenv').config();

const { assertJwtSecret } = require('./lib/auth');

// Fail-Closed (CT-N2): ohne ausreichend langes JWT_SECRET startet der Server nicht (außer NODE_ENV=development).
try {
  assertJwtSecret();
} catch (err) {
  console.error(`FATAL: ${err.message}`);
  process.exit(1);
}

const { createApp } = require('./app');
const { initMarket } = require('./lib/stockMarket');
const { initCommunity } = require('./lib/community');
const db = require('./db');

const app = createApp();
const PORT = process.env.PORT || 3005;

// Erst wenn alle Tabellen und Spalten stehen und geprüft sind (db.ready, Fix-Welle 2 Fund 8), nimmt der Server
// Anfragen an. Schlägt Migration oder Schemaprüfung fehl, beendet er sich mit Code 1 statt halb zu laufen.
// Danach: gemeinsame Börse (Kurse aus der DB, Kurs-Ticks) und Community (Projekt, Wochenabschluss, Timer).
db.ready.then(() => {
  initMarket();
  initCommunity().catch(err => console.error('[Start] Community-Initialisierung fehlgeschlagen:', err));

  const server = app.listen(PORT, () => {
    console.log('Dev Tycoon is live on port ' + PORT);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Stop the existing process or set a different PORT.`);
      process.exit(1);
    }
    console.error('Server startup error:', err);
    process.exit(1);
  });
}, (err) => {
  console.error(`FATAL: Datenbank nicht bereit – ${err.message}`);
  process.exit(1);
});
