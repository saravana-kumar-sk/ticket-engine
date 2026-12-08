import { pool, withTransaction } from '../db.js';
import { DomainError } from '../errors.js';
import { computeRefund } from './refund.policy.js';

/** VIP seats cost twice the event's base price (flexible refunds, lounge access — see docs/policies). */
export const VIP_PRICE_MULTIPLIER = 2;

export async function createBooking({ idempotencyKey, userId, eventId, seatsBooked, requestHash, ticketTier = 'STANDARD' }) {
  return withTransaction(async (client) => {
    // 1. Idempotency check
    const ikResult = await client.query(
      'SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE key = $1',
      [idempotencyKey]
    );

    if (ikResult.rowCount > 0) {
      const cached = ikResult.rows[0];
      if (cached.request_hash !== requestHash) {
        throw new DomainError(
          'Idempotency key reused with different request payload',
          422
        );
      }
      return { ...cached.response_body, replayed: true };
    }

    // 2. Lock the event row to prevent oversell
    const evtResult = await client.query(
      'SELECT id, available_seats, price_paise FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );

    if (evtResult.rowCount === 0) {
      throw new DomainError('Event not found', 404);
    }

    const event = evtResult.rows[0];

    // 3. Validate seat availability
    if (event.available_seats < seatsBooked) {
      throw new DomainError(
        `Only ${event.available_seats} seat(s) available`,
        409
      );
    }

    const multiplier = ticketTier === 'VIP' ? VIP_PRICE_MULTIPLIER : 1;
    const totalAmountPaise = event.price_paise * seatsBooked * multiplier;

    // 4. Decrement available_seats
    await client.query(
      'UPDATE events SET available_seats = available_seats - $1 WHERE id = $2',
      [seatsBooked, eventId]
    );

    // 5. Insert booking record
    const bookingResult = await client.query(
      `INSERT INTO bookings (event_id, user_id, seats_booked, total_amount_paise, status, ticket_tier)
       VALUES ($1, $2, $3, $4, 'CONFIRMED', $5)
       RETURNING *`,
      [eventId, userId, seatsBooked, totalAmountPaise, ticketTier]
    );

    const booking = bookingResult.rows[0];

    // 6. Insert audit log
    await client.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'BOOKING_CREATED', 'booking', $2, $3)`,
      [
        userId,
        booking.id,
        JSON.stringify({ eventId, seatsBooked, totalAmountPaise, ticketTier }),
      ]
    );

    // 7. Store idempotency response
    const responseBody = {
      booking: {
        id: booking.id,
        eventId: booking.event_id,
        userId: booking.user_id,
        seatsBooked: booking.seats_booked,
        totalAmountPaise: booking.total_amount_paise,
        ticketTier: booking.ticket_tier,
        status: booking.status,
        createdAt: booking.created_at,
      },
    };

    await client.query(
      `INSERT INTO idempotency_keys (key, user_id, request_hash, response_status, response_body)
       VALUES ($1, $2, $3, $4, $5)`,
      [idempotencyKey, userId, requestHash, 201, responseBody]
    );

    return { ...responseBody, replayed: false };
  });
}

export async function cancelBooking(opts) {
  return withTransaction((client) => cancelBookingInTx(client, opts));
}

/**
 * Cancellation inside a caller-owned transaction (used by the REST endpoint and the AI agent).
 * Locks the booking row (SELECT … FOR UPDATE), applies the refund policy, restores seats, audits.
 *
 * @param {import('pg').PoolClient | { query: Function }} client
 * @param {{ bookingId: string, userId: string, role?: string, reason?: string | null,
 *           requireRefundable?: boolean, now?: Date }} opts
 */
export async function cancelBookingInTx(client, { bookingId, userId, role, reason = null, requireRefundable = false, now = new Date() }) {
  {
    // Lock booking row first
    const bookingResult = await client.query(
      `SELECT b.id, b.event_id, b.user_id, b.seats_booked, b.status, b.ticket_tier,
              b.total_amount_paise, e.event_date
       FROM bookings b
       JOIN events e ON e.id = b.event_id
       WHERE b.id = $1
       FOR UPDATE OF b`,
      [bookingId]
    );

    if (bookingResult.rowCount === 0) {
      throw new DomainError('Booking not found', 404);
    }

    const booking = bookingResult.rows[0];

    if (booking.status === 'CANCELLED') {
      throw new DomainError('Booking is already cancelled', 409);
    }

    if (booking.user_id !== userId && role !== 'ADMIN') {
      throw new DomainError('Forbidden', 403);
    }

    // Refund per docs/policies/refund_policy.md (deterministic, never LLM-computed)
    const refund = computeRefund({
      ticketTier: booking.ticket_tier,
      totalAmountPaise: booking.total_amount_paise,
      eventDate: booking.event_date,
      now,
    });
    if (!refund.cancellable) {
      throw new DomainError(refund.rule, 409);
    }
    if (requireRefundable && !refund.refundable) {
      throw new DomainError(refund.rule, 409);
    }

    // Lock event row
    const eventResult = await client.query(
      'SELECT id, available_seats FROM events WHERE id = $1 FOR UPDATE',
      [booking.event_id]
    );

    if (eventResult.rowCount === 0) {
      throw new DomainError('Event not found', 404);
    }

    // Restore seats
    await client.query(
      'UPDATE events SET available_seats = available_seats + $1 WHERE id = $2',
      [booking.seats_booked, booking.event_id]
    );

    // Mark cancelled
    const { rows } = await client.query(
      `UPDATE bookings
         SET status = 'CANCELLED', cancelled_at = $2, refund_amount_paise = $3, cancellation_reason = $4
       WHERE id = $1 RETURNING *`,
      [bookingId, now.toISOString(), refund.refundAmountPaise, reason]
    );

    // Audit log
    await client.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'BOOKING_CANCELLED', 'booking', $2, $3)`,
      [
        userId,
        bookingId,
        JSON.stringify({ eventId: booking.event_id, seatsRestored: booking.seats_booked,
          refundPercent: refund.refundPercent, refundAmountPaise: refund.refundAmountPaise, reason }),
      ]
    );

    return { booking: rows[0], refund };
  }
}

export async function listUserBookings({ userId, page = 1, limit = 20 }) {
  const offset = (page - 1) * limit;

  const { rows } = await pool.query(
    `SELECT b.*, e.title AS event_title, e.venue, e.event_date
     FROM bookings b
     JOIN events e ON e.id = b.event_id
     WHERE b.user_id = $1
     ORDER BY b.created_at DESC
     LIMIT $2 OFFSET $3`,
    [userId, limit, offset]
  );

  return rows;
}
