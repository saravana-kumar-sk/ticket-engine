# Deploying the live demo (free tier)

The hosted demo is one Docker container (Express API + web UI at `/`) plus a Postgres database with pgvector.

| Piece | Free service | Why |
|---|---|---|
| App (Express API + UI) | **Render** web service (free) | Builds `apps/express-api/Dockerfile` straight from GitHub; HTTPS URL included |
| Database | **Neon** Postgres (free) | Supports the `vector` extension (pgvector); free tier does not expire |
| LLM + embeddings | **Google AI Studio** Gemini key (free tier) | Used by the RAG support assistant |

On every start the container runs `apps/express-api/start.sh`:
1. `node-pg-migrate up` — creates tables, the `vector` extension and `knowledge_chunks` (idempotent)
2. `seed.js` — demo customer + organizer accounts, 6 upcoming demo events, and the RAG knowledge base (ingested once, when empty)
3. starts the API on `$PORT`

## 1. Database — Neon

1. Sign up at https://neon.tech and create a project (region: **AWS Asia Pacific (Singapore)** is closest to India).
2. Copy the connection string from **Connection Details** (choose the *pooled* connection). It looks like
   `postgresql://USER:PASSWORD@ep-xxxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`
3. Nothing else: migrations run automatically on the first deploy (Neon allows `CREATE EXTENSION vector`).

## 2. Gemini key

Create a key at https://aistudio.google.com/apikey. Keep it out of git (`.env` is ignored).

## 3. App — Render

1. Push this repo to GitHub (the `render.yaml` Blueprint lives at the repo root).
2. Sign up at https://render.com with GitHub → **New → Blueprint** → pick this repo.
3. Render reads `render.yaml` and asks for the two secret values:
   - `DATABASE_URL` = the Neon connection string
   - `GEMINI_API_KEY` = your Gemini key
4. **Apply**. The first build takes ~3–5 minutes. Your URL is `https://ticket-engine-XXXX.onrender.com`.

Check it:
- `https://<your-app>.onrender.com/health` → `{"status":"ok"}`
- `https://<your-app>.onrender.com/` → the web UI with **Try as demo customer**
- `https://<your-app>.onrender.com/docs` → Swagger

## Free-tier behaviour to know

- **Render free services sleep after ~15 minutes idle.** The first visit after that takes ~30–60 s to wake up; the page footer says so. To keep it awake while you are actively applying, ping `/health` every 10 minutes with a free uptime monitor (e.g. UptimeRobot).
- **Neon** suspends compute when idle; the first query wakes it in a few seconds (`PG_CONNECT_TIMEOUT_MS=10000` covers it).
- **Gemini quota:** the support assistant allows 30 questions per visitor per 15 min and `RAG_DAILY_LIMIT=200` per day in total, so a public link cannot burn your key's quota.
- Demo accounts are shared. Anyone can book or cancel with them; demo events are re-created with future dates on each restart.

## Environment variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | yes | — | Postgres with pgvector |
| `JWT_SECRET` | yes | — | JWT signing (Render generates one) |
| `GEMINI_API_KEY` | for RAG | — | Embeddings + answers |
| `DEMO_MODE` | no | `false` | Show one-click demo logins in the UI |
| `DEMO_PASSWORD` | no | `demo-pass-2026` | Password of the shared demo accounts |
| `RAG_DAILY_LIMIT` | no | `0` (unlimited) | Total support questions per day |
| `GEMINI_GENERATION_MODEL` / `GEMINI_FALLBACK_MODEL` | no | `gemini-3.5-flash-lite` / `gemini-3.5-flash` | Answer models |
| `PG_POOL_MAX`, `PG_CONNECT_TIMEOUT_MS` | no | `20`, `2000` | Pool size / connect timeout |
| `PORT` | set by host | `3000` | Listen port |
