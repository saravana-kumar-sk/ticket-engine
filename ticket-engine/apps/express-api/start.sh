#!/bin/sh
# Container entrypoint for the hosted demo (Render / Railway / Koyeb / any Docker host).
#   1. apply DB migrations (idempotent)
#   2. seed demo accounts + events, and load the RAG knowledge base once
#   3. start the Express API (serves the web UI at "/")
set -e
cd /app

echo "[start] running migrations"
npx node-pg-migrate -m packages/core/migrations up --no-check-order

echo "[start] seeding demo data"
node apps/express-api/src/seed.js || echo "[start] seed step failed — starting the API anyway"

echo "[start] starting API"
exec node apps/express-api/src/server.js
