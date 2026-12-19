# Multi-stage build for Dev Tycoon
FROM node:22-alpine AS builder

WORKDIR /app

# Install frontend dependencies (Lockfile erzwingen)
COPY package*.json ./
RUN npm ci

# Copy all files and build frontend
COPY . .
RUN npm run build

# Production stage
FROM node:22-alpine

WORKDIR /app

# Daten-Verzeichnis für SQLite (Fix-Welle 2, Fund 10): der Server läuft als Benutzer "node" (UID 1000) und darf nur
# hier schreiben; Code und node_modules gehören root und sind für den Prozess schreibgeschützt.
RUN mkdir -p /app/data && chown node:node /app/data && chmod 0750 /app/data

# Install backend dependencies
COPY backend/package*.json ./backend/
RUN cd backend && npm ci --omit=dev

# Copy built frontend from builder
COPY --from=builder /app/dist ./dist

# Copy backend source
COPY backend/ ./backend/

# Expose port (default 3005)
EXPOSE 3005

# Environment variables
ENV PORT=3005
ENV NODE_ENV=production
ENV DB_PATH=/app/data/database.sqlite

# Persistente Daten als Volume (docker run -v codetycoon-data:/app/data …)
VOLUME ["/app/data"]

# Nicht als root laufen
USER node

# Run the unified server
CMD ["node", "backend/server.js"]
