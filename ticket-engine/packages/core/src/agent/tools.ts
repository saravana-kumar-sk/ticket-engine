import type { FunctionDeclaration } from '@google/genai';
import type { TicketTier } from '../rag/types.js';
import type { AgentBackend, AgentContext, AgentBooking, ToolAuditEntry } from './types.js';

/** JSON-schema tool declarations sent to Gemini. The model only ever sees these, never the DB. */
export const functionDeclarations: FunctionDeclaration[] = [
  {
    name: 'search_policies',
    description:
      'Search the official booking policies (refund rules, VIP pass benefits, venue entry rules, booking error codes). ' +
      'Returns grounded policy passages with their source document. Use before stating any policy or eligibility rule.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look up, in plain words.' },
        ticketTier: { type: 'string', enum: ['STANDARD', 'VIP', 'ALL'], description: 'Limit to one ticket tier.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_my_bookings',
    description:
      "List the signed-in user's own bookings (id, event, date, tier, status). Use when the user refers to a booking without giving its id.",
    parametersJsonSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_booking_status',
    description:
      "Fetch live details of one of the signed-in user's bookings: status, ticket tier, seats, amount, event title, venue and date.",
    parametersJsonSchema: {
      type: 'object',
      properties: { bookingId: { type: 'string', description: 'Booking id (UUID) exactly as shown to the user.' } },
      required: ['bookingId'],
      additionalProperties: false,
    },
  },
  {
    name: 'cancel_booking',
    description:
      'Request cancellation of one of the user\'s bookings. The server computes the refund from the policy. ' +
      'The FIRST call only returns a refund quote with status "confirmation_required": show it to the user and ask them to confirm. ' +
      'Call again only after the user explicitly confirms in a new message; the server rejects confirmation in the same turn.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        bookingId: { type: 'string' },
        reason: { type: 'string', description: "The user's reason for cancelling, in their words." },
      },
      required: ['bookingId', 'reason'],
      additionalProperties: false,
    },
  },
];

export type ToolName = 'search_policies' | 'list_my_bookings' | 'get_booking_status' | 'cancel_booking';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIERS: TicketTier[] = ['STANDARD', 'VIP', 'ALL'];

/** Thrown for bad LLM-supplied arguments; returned to the model as a tool error, never a 500. */
export class ToolArgumentError extends Error {}

function str(args: Record<string, unknown>, key: string, { required = true, max = 500 } = {}): string | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw new ToolArgumentError(`"${key}" is required`);
    return undefined;
  }
  if (typeof v !== 'string') throw new ToolArgumentError(`"${key}" must be a string`);
  const t = v.trim();
  if (t.length > max) throw new ToolArgumentError(`"${key}" is too long`);
  return t;
}

function bookingIdArg(args: Record<string, unknown>): string {
  const id = str(args, 'bookingId')!.replace(/^#/, '');
  // Unknown formats (e.g. "TKT-9042") are answered as "not found" rather than hitting the DB.
  return id;
}

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

function publicBooking(b: AgentBooking) {
  return {
    bookingId: b.bookingId,
    status: b.status,
    ticketTier: b.ticketTier,
    seatsBooked: b.seatsBooked,
    amountPaid: rupees(b.totalAmountPaise),
    event: b.eventTitle,
    venue: b.venue,
    eventDate: b.eventDate,
    ...(b.status === 'CANCELLED'
      ? { cancelledAt: b.cancelledAt, refunded: b.refundAmountPaise == null ? 'not recorded (cancelled before refunds were tracked)' : rupees(b.refundAmountPaise) }
      : {}),
  };
}

/**
 * Executes one tool call. `ctx.userId` comes from the verified JWT (auth middleware),
 * so the model can never act on another user's data even if it names their booking id.
 */
export async function executeTool(
  name: string,
  rawArgs: Record<string, unknown> | undefined,
  ctx: AgentContext,
  backend: AgentBackend
): Promise<{ response: Record<string, unknown>; audit: ToolAuditEntry }> {
  const args = rawArgs ?? {};
  const audit = (executionStatus: ToolAuditEntry['executionStatus'], detail?: string): ToolAuditEntry => ({
    toolName: name,
    args,
    executionStatus,
    ...(detail ? { detail } : {}),
  });

  try {
    switch (name as ToolName) {
      case 'search_policies': {
        const query = str(args, 'query', { max: 1000 })!;
        const tierArg = str(args, 'ticketTier', { required: false }) as TicketTier | undefined;
        if (tierArg && !TIERS.includes(tierArg)) throw new ToolArgumentError('ticketTier must be STANDARD, VIP or ALL');
        const r = await backend.searchPolicies(query, tierArg);
        return {
          response: r.guardrailTriggered
            ? { found: false, note: 'No matching policy found. Do not guess; tell the user the policies do not cover this.' }
            : { found: true, passages: r.passages },
          audit: audit('ok', r.guardrailTriggered ? 'guardrail' : `${r.passages.length} passages`),
        };
      }
      case 'list_my_bookings': {
        const list = await backend.listBookings(ctx);
        return { response: { bookings: list.map(publicBooking) }, audit: audit('ok', `${list.length} bookings`) };
      }
      case 'get_booking_status': {
        const bookingId = bookingIdArg(args);
        const b = UUID_RE.test(bookingId) ? await backend.getBooking(ctx, bookingId) : null;
        if (!b) {
          return {
            response: { found: false, note: 'No booking with this id exists for the signed-in user.' },
            audit: audit('rejected', 'not found or not owned'),
          };
        }
        return { response: { found: true, booking: publicBooking(b) }, audit: audit('ok') };
      }
      case 'cancel_booking': {
        const bookingId = bookingIdArg(args);
        const reason = str(args, 'reason', { max: 300 })!;
        if (!UUID_RE.test(bookingId)) {
          return { response: { status: 'not_found' }, audit: audit('rejected', 'invalid id') };
        }
        const out = await backend.requestCancellation(ctx, bookingId, reason);
        switch (out.status) {
          case 'not_found':
            return { response: { status: 'not_found', note: 'No such booking for this user.' }, audit: audit('rejected', 'not found or not owned') };
          case 'already_cancelled':
            return { response: { status: 'already_cancelled', booking: publicBooking(out.booking) }, audit: audit('rejected', 'already cancelled') };
          case 'not_eligible':
            return {
              response: { status: 'not_eligible', rule: out.quote.rule, hoursBeforeEvent: out.quote.hoursBeforeEvent },
              audit: audit('rejected', out.quote.rule),
            };
          case 'confirmation_required':
            return {
              response: {
                status: 'confirmation_required',
                refundPercent: out.quote.refundPercent,
                refundAmount: rupees(out.quote.refundAmountPaise),
                rule: out.quote.rule,
                expiresAt: out.expiresAt,
                instruction: 'Show this quote and ask the user to reply "yes" to confirm. Do not call cancel_booking again in this turn.',
              },
              audit: audit('ok', `quote ${out.quote.refundPercent}%`),
            };
          case 'cancelled':
            return {
              response: {
                status: 'cancelled',
                refundAmount: rupees(out.quote.refundAmountPaise),
                refundPercent: out.quote.refundPercent,
                booking: publicBooking(out.booking),
                note: 'Refunds reach the original payment method within 5 to 7 business days.',
              },
              audit: audit('ok', `cancelled, refund ${out.quote.refundAmountPaise} paise`),
            };
        }
      }
      // eslint-disable-next-line no-fallthrough
      default:
        return { response: { error: `Unknown tool "${name}"` }, audit: audit('rejected', 'unknown tool') };
    }
  } catch (err) {
    if (err instanceof ToolArgumentError) {
      return { response: { error: `Invalid arguments: ${err.message}` }, audit: audit('rejected', err.message) };
    }
    return { response: { error: 'The tool failed. Apologise and suggest trying again later.' }, audit: audit('error', (err as Error).message) };
  }
}
