/**
 * Integration test: the Postgres agent backend against a real database (DATABASE_URL, migrations applied).
 * Covers SQL-level ownership, SELECT … FOR UPDATE cancellation, the two-step confirmation and refunds.
 * Creates its own users/events/bookings and deletes them afterwards.
 */
import { createPgAgentBackend } from '../src/agent/index.js';
import { pool } from '../src/db.js';

const backend = createPgAgentBackend();
const tag = `agenttest-${Date.now()}`;
let alice: string, bob: string, eventLater: number, eventSoon: number;
let stdBooking: string, vipSoonBooking: string, bobBooking: string;

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return (await pool.query(sql, params)).rows as T[];
}
const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

beforeAll(async () => {
  const mkUser = async (n: string) =>
    (await q<{ id: string }>(`INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, 'x', 'CUSTOMER') RETURNING id`, [n, `${n}-${tag}@example.com`]))[0].id;
  alice = await mkUser('alice');
  bob = await mkUser('bob');
  const mkEvent = async (h: number) =>
    (await q<{ id: number }>(
      `INSERT INTO events (organizer_id, title, venue, event_date, total_seats, available_seats, price_paise)
       VALUES ($1, $2, 'Test Hall', $3, 10, 7, 79900) RETURNING id`, [alice, `${tag} event ${h}h`, hours(h)]))[0].id;
  eventLater = await mkEvent(240);
  eventSoon = await mkEvent(3);
  const mkBooking = async (userId: string, eventId: number, tier: string, seats: number, amount: number) =>
    (await q<{ id: string }>(
      `INSERT INTO bookings (event_id, user_id, seats_booked, total_amount_paise, ticket_tier) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [eventId, userId, seats, amount, tier]))[0].id;
  stdBooking = await mkBooking(alice, eventLater, 'STANDARD', 2, 159800);
  vipSoonBooking = await mkBooking(alice, eventSoon, 'VIP', 1, 159800);
  bobBooking = await mkBooking(bob, eventLater, 'STANDARD', 1, 79900);
});

afterAll(async () => {
  const users = [alice, bob].filter(Boolean);
  await q(`DELETE FROM agent_pending_cancellations WHERE user_id = ANY($1)`, [users]);
  await q(`DELETE FROM audit_logs WHERE actor_id = ANY($1)`, [users]);
  await q(`DELETE FROM bookings WHERE user_id = ANY($1)`, [users]);
  await q(`DELETE FROM events WHERE organizer_id = ANY($1)`, [users]);
  await q(`DELETE FROM users WHERE id = ANY($1)`, [users]);
  await pool.end();
});

describe('Postgres agent backend', () => {
  it("ownership is enforced in SQL: another user's booking is 'not found'", async () => {
    expect(await backend.getBooking({ userId: alice, requestId: 'r' }, bobBooking)).toBeNull();
    expect(await backend.requestCancellation({ userId: alice, requestId: 'r' }, bobBooking, 'x')).toEqual({ status: 'not_found' });
    const own = await backend.getBooking({ userId: bob, requestId: 'r' }, bobBooking);
    expect(own?.ticketTier).toBe('STANDARD');
  });

  it('VIP booking within 6 hours is not eligible and is left untouched', async () => {
    const out = await backend.requestCancellation({ userId: alice, requestId: 'r1' }, vipSoonBooking, 'sick');
    expect(out.status).toBe('not_eligible');
    expect((await q<{ status: string }>(`SELECT status FROM bookings WHERE id = $1`, [vipSoonBooking]))[0].status).toBe('CONFIRMED');
  });

  it('two-step cancellation: same request only quotes; a later request executes with the policy refund', async () => {
    const first = await backend.requestCancellation({ userId: alice, requestId: 'req-A' }, stdBooking, 'plans changed');
    expect(first.status).toBe('confirmation_required');
    const again = await backend.requestCancellation({ userId: alice, requestId: 'req-A' }, stdBooking, 'plans changed');
    expect(again.status).toBe('confirmation_required'); // same turn cannot confirm
    expect((await q<{ status: string }>(`SELECT status FROM bookings WHERE id = $1`, [stdBooking]))[0].status).toBe('CONFIRMED');

    const done = await backend.requestCancellation({ userId: alice, requestId: 'req-B' }, stdBooking, 'plans changed');
    expect(done.status).toBe('cancelled');
    const row = (await q<{ status: string; refund_amount_paise: number; cancellation_reason: string }>(
      `SELECT status, refund_amount_paise, cancellation_reason FROM bookings WHERE id = $1`, [stdBooking]))[0];
    expect(row).toEqual({ status: 'CANCELLED', refund_amount_paise: 79900, cancellation_reason: 'plans changed' });
    const seats = (await q<{ available_seats: number }>(`SELECT available_seats FROM events WHERE id = $1`, [eventLater]))[0];
    expect(seats.available_seats).toBe(9); // 7 + 2 restored

    // Idempotent: asking again reports already_cancelled, no double refund.
    const repeat = await backend.requestCancellation({ userId: alice, requestId: 'req-C' }, stdBooking, 'again');
    expect(repeat.status).toBe('already_cancelled');
  });

  it('audit log records tool executions', async () => {
    await backend.audit({ userId: alice, requestId: 'req-A' }, { toolName: 'get_booking_status', args: { bookingId: stdBooking }, executionStatus: 'ok' });
    const rows = await q<{ entity_id: string; metadata: { executionStatus: string } }>(
      `SELECT entity_id, metadata FROM audit_logs WHERE actor_id = $1 AND action = 'AGENT_TOOL_CALL'`, [alice]);
    expect(rows[0]).toMatchObject({ entity_id: 'get_booking_status', metadata: { executionStatus: 'ok' } });
  });
});
