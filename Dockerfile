# ---- Build Stage (native better-sqlite3 compilation) ----
FROM node:20-alpine AS builder

WORKDIR /app

RUN apk add --no-cache python3 make g++

COPY package.json ./
RUN npm install --omit=dev

# ---- Runtime Stage ----
FROM node:20-alpine

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3080 \
    DB_PATH=/app/data/health.db

COPY --from=builder /app/node_modules ./node_modules
COPY package.json server.js ./
COPY public ./public

RUN mkdir -p /app/data

EXPOSE 3080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3080/api/health/status || exit 1

CMD ["node", "server.js"]
