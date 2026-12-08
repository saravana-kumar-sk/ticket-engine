import { pool, withTransaction } from '../db.js';
import { cancelBookingInTx } from '../services/booking.service.js';
import { computeRefund } from '../services/refund.policy.js';
import { retrievePolicyContext } from '../rag/queryService.js';
import type { TicketTier } from '../rag/types.js';
import type {
  AgentBackend,
  AgentBooking,
  AgentContext,
  CancelOutcome,
  PolicySearchResult,
  RefundQuote,
  ToolAuditEntry,
} from './types.js';

/** How long a cancellation quote stays valid for the user's "yes". */
export const CONFIRMATION_TTL_MINUTES = Number(process.env.AGENT_CONFIRM_TTL_MINUTES ?? 10);

interface BookingRow {
  id: string;
  status: 'CONFIRMED' | 'CANCELLED';
  ticket_tier: 'STANDARD' | 'VIP';
  seats_booked: number;
  total_amount_paise: number;
  refund_amount_paise: number | null;
  cancelled_at: Date | null;
  event_title: string;
  venue: string;
  event_date: Date;
}

const BOOKING_SELECT = `
  SELECT b.id, b.status, b.ticket_tier, b.seats_booked, b.total_amount_paise,
         b.refund_amount_paise, b.cancelled_at,
         e.title AS event_title, e.venue, e.event_date
  FROM bookings b
  JOIN events e ON e.id = b.event_id`;

function toAgentBooking(r: BookingRow): AgentBooking {
  return {
    bookingId: r.id,
    status: r.status,
    ticketTier: r.ticket_tier,
    seatsBooked: r.seats_booked,
    totalAmountPaise: r.total_amount_paise,
    eventTitle: r.event_title,
    venue: r.venue,
    eventDate: new Date(r.event_date).toISOString(),
    refundAmountPaise: r.refund_amount_paise,
    cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
  };
}

type Quote = ReturnType<typeof computeRefund>;
const asQuote = (q: Quote): RefundQuote => ({ ...q });

export function createPgAgentBackend(): AgentBackend {
  return {
    async searchPolicies(query: string, ticketTier?: TicketTier): Promise<PolicySearchResult> {
      const ctx = await retrievePolicyContext(query, ticketTier);
      return {
        guardrailTriggered: ctx.guardrailTriggered,
        passages: ctx.chunks.map((c) => ({ sourceDoc: c.sourceDoc, ticketTier: c.ticketTier, content: c.content })),
        citations: ctx.citations,
      };
    },

    // Ownership is enforced IN the query (user_id = $2): another user's booking is simply "not found",
    // so the tool cannot even reveal that the id exists.
    async getBooking(ctx: AgentContext, bookingId: string): Promise<AgentBooking | null> {
      const { rows } = await pool.query<BookingRow>(`${BOOKING_SELECT} WHERE b.id = $1 AND b.user_id = $2`, [
        bookingId,
        ctx.userId,
      ]);
      return rows[0] ? toAgentBooking(rows[0]) : null;
    },

    async listBookings(ctx: AgentContext): Promise<AgentBooking[]> {
      const { rows } = await pool.query<BookingRow>(
        `${BOOKING_SELECT} WHERE b.user_id = $1 ORDER BY b.created_at DESC LIMIT 20`,
        [ctx.userId]
      );
      return rows.map(toAgentBooking);
    },

    async requestCancellation(ctx: AgentContext, bookingId: string, reason: string): Promise<CancelOutcome> {
      return withTransaction(async (client: { query: typeof pool.query }) => {
        const { rows } = await client.query<BookingRow & { event_id: number }>(
          `${BOOKING_SELECT} WHERE b.id = $1 AND b.user_id = $2 FOR UPDATE OF b`,
          [bookingId, ctx.userId]
        );
        const row = rows[0];
        if (!row) return { status: 'not_found' } as const;
        if (row.status === 'CANCELLED') return { status: 'already_cancelled', booking: toAgentBooking(row) } as const;

        const quote = computeRefund({
          ticketTier: row.ticket_tier,
          totalAmountPaise: row.total_amount_paise,
          eventDate: row.event_date,
        });
        if (!quote.cancellable || !quote.refundable) {
          await client.query('DELETE FROM agent_pending_cancellations WHERE user_id = $1 AND booking_id = $2', [
            ctx.userId,
            bookingId,
          ]);
          return { status: 'not_eligible', quote: asQuote(quote) } as const;
        }

        const pending = await client.query<{ request_id: string; refund_amount_paise: number }>(
          `SELECT request_id, refund_amount_paise FROM agent_pending_cancellations
            WHERE user_id = $1 AND booking_id = $2 AND consumed_at IS NULL AND expires_at > NOW()
            FOR UPDATE`,
          [ctx.userId, bookingId]
        );
        const p = pending.rows[0];

        // Execute only when the quote was issued by an EARLIER request (the user replied in a new turn)
        // and the refund has not changed since (e.g. a refund window boundary was crossed).
        if (p && p.request_id !== ctx.requestId && p.refund_amount_paise === quote.refundAmountPaise) {
          const result = await cancelBookingInTx(client, {
            bookingId,
            userId: ctx.userId,
            role: 'CUSTOMER',
            reason,
            requireRefundable: true,
          });
          await client.query(
            `UPDATE agent_pending_cancellations SET consumed_at = NOW() WHERE user_id = $1 AND booking_id = $2`,
            [ctx.userId, bookingId]
          );
          const fresh = await client.query<BookingRow>(`${BOOKING_SELECT} WHERE b.id = $1`, [bookingId]);
          return { status: 'cancelled', quote: asQuote(result.refund), booking: toAgentBooking(fresh.rows[0]) } as const;
        }

        const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MINUTES * 60_000).toISOString();
        await client.query(
          `INSERT INTO agent_pending_cancellations
             (user_id, booking_id, refund_amount_paise, refund_percent, reason, request_id, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (user_id, booking_id) DO UPDATE SET
             refund_amount_paise = EXCLUDED.refund_amount_paise,
             refund_percent = EXCLUDED.refund_percent,
             reason = EXCLUDED.reason,
             request_id = EXCLUDED.request_id,
             created_at = NOW(),
             expires_at = EXCLUDED.expires_at,
             consumed_at = NULL`,
          [ctx.userId, bookingId, quote.refundAmountPaise, quote.refundPercent, reason, ctx.requestId, expiresAt]
        );
        return { status: 'confirmation_required', quote: asQuote(quote), expiresAt } as const;
      });
    },

    async audit(ctx: AgentContext, entry: ToolAuditEntry): Promise<void> {
      await pool.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'AGENT_TOOL_CALL', 'agent_tool', $2, $3)`,
        [
          ctx.userId,
          entry.toolName.slice(0, 100),
          JSON.stringify({ requestId: ctx.requestId, args: entry.args, executionStatus: entry.executionStatus, detail: entry.detail }),
        ]
      );
    },
  };
}
