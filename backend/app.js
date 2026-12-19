// Express-App ohne Start-Seiteneffekte (kein listen, keine Timer der Börse) – server.js startet sie, Tests nutzen
// createApp() direkt.
const express = require('express');
const path = require('path');
const cors = require('cors');
const compression = require('compression');
const authRoutes = require('./routes/auth');
const gameRoutes = require('./routes/game');
const chatRoutes = require('./routes/chat');
const stockRoutes = require('./routes/stocks');
const communityRoutes = require('./routes/community');
const { parseTrustProxy } = require('./lib/proxy');
const { securityHeaders } = require('./lib/securityHeaders');

function createApp(env = process.env) {
  const app = express();

  // Client-IP hinter dem Reverse-Proxy (lib/proxy.js) – Grundlage aller IP-Rate-Limits
  app.set('trust proxy', parseTrustProxy(env.TRUST_PROXY, env.NODE_ENV));
  app.disable('x-powered-by');

  // Sicherheits-Header und CSP für alle Antworten (lib/securityHeaders.js, CT-N6)
  app.use(securityHeaders(env));

  // Gzip all responses (JS: 181KB → ~54KB, CSS: 32KB → ~7KB)
  app.use(compression());

  // CORS: restrict to ALLOWED_ORIGIN in production, open in dev
  const ALLOWED_ORIGIN = env.ALLOWED_ORIGIN;
  app.use(cors(ALLOWED_ORIGIN
    ? { origin: ALLOWED_ORIGIN, credentials: true }
    : { origin: true }
  ));

  // 1 MB body cap — Spielstände sind ~30–80 KB, gespeichert werden höchstens 512 KB (routes/game.js)
  app.use(express.json({ limit: '1mb' }));

  // Route Handlers
  app.use('/api/auth', authRoutes);
  app.use('/api/game', gameRoutes);
  app.use('/api/chat', chatRoutes);
  app.use('/api/stocks', stockRoutes);
  app.use('/api/community', communityRoutes);

  // Health Check Endpoint
  app.get('/health', (req, res) => {
    res.json({ status: 'ok', message: 'Dev Tycoon API is running.' });
  });

  // Serve static files — hashed assets (JS/CSS) cached 1 year, index.html never cached
  const distPath = path.join(__dirname, '../dist');
  app.use(express.static(distPath, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      } else if (/\.(js|css|woff2?|ttf|svg|png|ico)$/.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  }));

  // Fallback for SPA routing
  app.get('*', (req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });

  return app;
}

module.exports = { createApp };
