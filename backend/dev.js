// Lokaler Entwicklungsstart (npm run dev): setzt NODE_ENV=development, falls nichts gesetzt ist. Ohne JWT_SECRET gilt
// dann ein zufälliger Schlüssel pro Prozess (lib/auth.js). Plattformunabhängig, daher kein `NODE_ENV=… node` im Skript.
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
require('./server');
