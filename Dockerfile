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

# Run the unified server
CMD ["node", "backend/server.js"]
