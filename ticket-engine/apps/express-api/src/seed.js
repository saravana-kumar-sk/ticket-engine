// Idempotent demo bootstrap, run on every container start (see apps/express-api/start.sh):
//   1. demo accounts (customer + organizer) so a visitor can try the app in one click
//   2. a handful of upcoming demo events (re-created with future dates when they expire)
//   3. RAG knowledge base: ingests docs/policies once, when knowledge_chunks is empty
// Safe to run repeatedly; it never deletes user data.
import 'dotenv/config';
import { pool, hashPassword } from '@ticket-engine/core';

export const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'demo-pass-2026';
export const DEMO_ACCOUNTS = [
  { name: 'Demo Customer', email: 'customer@demo.ticket-engine.dev', role: 'CUSTOMER' },
  { name: 'Demo Organizer', email: 'organizer@demo.ticket-engine.dev', role: 'ORGANIZER' },
];

const DEMO_EVENTS = [
  { title: 'Chennai Indie Music Night', venue: 'Phoenix Marketcity, Chennai', days: 12, seats: 120, price: 79900 },
  { title: 'Bengaluru Tech Talks: Scaling Node.js', venue: 'NIMHANS Convention Centre, Bengaluru', days: 20, seats: 300, price: 49900 },
  { title: 'Stand-up Comedy Special', venue: 'Museum Theatre, Chennai', days: 9, seats: 80, price: 59900 },
  { title: 'Carnatic Fusion Evening', venue: 'Music Academy, Chennai', days: 27, seats: 200, price: 99900 },
  { title: 'Last-Seats Flash Sale (5 seats)', venue: 'Online Arena', days: 6, seats: 5, price: 19900 },
  { title: 'Startup Founders Meetup', venue: 'Koramangala Social, Bengaluru', days: 15, seats: 60, price: 0 },
];

async function ensureDemoUsers() {
  const hash = await hashPassword(DEMO_PASSWORD);
  const ids = {};
  for (const a of DEMO_ACCOUNTS) {
    const { rows } = await pool.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role
       RETURNING id`,
      [a.name, a.email, hash, a.role]
    );
    ids[a.role] = rows[0].id;
  }
  return ids;
}

async function ensureDemoEvents(organizerId) {
  let created = 0;
  for (const e of DEMO_EVENTS) {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM events WHERE organizer_id = $1 AND title = $2 AND event_date > NOW()`,
      [organizerId, e.title]
    );
    if (rowCount > 0) continue;
    const when = new Date(Date.now() + e.days * 86400000);
    when.setUTCHours(13, 30, 0, 0); // 7 pm IST
    await pool.query(
      `INSERT INTO events (organizer_id, title, venue, event_date, total_seats, available_seats, price_paise)
       VALUES ($1, $2, $3, $4, $5, $5, $6)`,
      [organizerId, e.title, e.venue, when.toISOString(), e.seats, e.price]
    );
    created++;
  }
  return created;
}

async function ensureKnowledgeBase() {
  if (!process.env.GEMINI_API_KEY) return 'skipped (no GEMINI_API_KEY)';
  const { rows } = await pool.query(
    `SELECT to_regclass('knowledge_chunks') IS NOT NULL AS ok`
  );
  if (!rows[0].ok) return 'skipped (knowledge_chunks table missing — run migrations)';
  const { rows: c } = await pool.query('SELECT COUNT(*)::int AS n FROM knowledge_chunks');
  if (c[0].n > 0 && process.env.RAG_FORCE_INGEST !== 'true') return `already loaded (${c[0].n} chunks)`;
  const { ingestPolicies } = await import('@ticket-engine/core/rag');
  const r = await ingestPolicies();
  return `ingested ${r.chunksUpserted} chunks from ${r.filesProcessed} files`;
}

export async function seed() {
  const ids = await ensureDemoUsers();
  const events = await ensureDemoEvents(ids.ORGANIZER);
  const kb = await ensureKnowledgeBase();
  return { demoUsers: Object.keys(ids).length, eventsCreated: events, knowledgeBase: kb };
}

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('/seed.js');
if (isMain) {
  seed()
    .then((r) => { console.log('[seed]', JSON.stringify(r)); return pool.end(); })
    .catch(async (err) => { console.error('[seed] failed:', err.message); await pool.end(); process.exit(1); });
}
