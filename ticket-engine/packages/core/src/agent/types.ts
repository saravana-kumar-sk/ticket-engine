import type { Content } from '@google/genai';
import type { Citation, TicketTier } from '../rag/types.js';

export type BookingTier = 'STANDARD' | 'VIP';

/** A booking as the agent is allowed to see it (only ever the caller's own). */
export interface AgentBooking {
  bookingId: string;
  status: 'CONFIRMED' | 'CANCELLED';
  ticketTier: BookingTier;
  seatsBooked: number;
  totalAmountPaise: number;
  eventTitle: string;
  venue: string;
  eventDate: string; // ISO
  refundAmountPaise: number | null;
  cancelledAt: string | null;
}

export interface RefundQuote {
  cancellable: boolean;
  refundable: boolean;
  refundPercent: number;
  refundAmountPaise: number;
  hoursBeforeEvent: number;
  rule: string;
}

export interface PolicySearchResult {
  guardrailTriggered: boolean;
  passages: { sourceDoc: string; ticketTier: TicketTier; content: string }[];
  citations: Citation[];
}

/** Context injected by the server — never taken from the LLM. */
export interface AgentContext {
  userId: string;
  /** Unique per HTTP request; a cancellation quote can only be executed by a LATER request. */
  requestId: string;
}

export type CancelOutcome =
  | { status: 'not_found' }
  | { status: 'already_cancelled'; booking: AgentBooking }
  | { status: 'not_eligible'; quote: RefundQuote }
  | { status: 'confirmation_required'; quote: RefundQuote; expiresAt: string }
  | { status: 'cancelled'; quote: RefundQuote; booking: AgentBooking };

/** Data access the tools need. Postgres in production, in-memory in tests. */
export interface AgentBackend {
  searchPolicies(query: string, ticketTier?: TicketTier): Promise<PolicySearchResult>;
  getBooking(ctx: AgentContext, bookingId: string): Promise<AgentBooking | null>;
  listBookings(ctx: AgentContext): Promise<AgentBooking[]>;
  /**
   * Two-step cancellation. First call stores a quote and returns `confirmation_required`;
   * a call from a later request (new user turn) within the expiry executes it.
   */
  requestCancellation(ctx: AgentContext, bookingId: string, reason: string): Promise<CancelOutcome>;
  audit(ctx: AgentContext, entry: ToolAuditEntry): Promise<void>;
}

export interface ToolAuditEntry {
  toolName: string;
  args: Record<string, unknown>;
  executionStatus: 'ok' | 'error' | 'rejected';
  detail?: string;
}

export interface ToolExecution {
  name: string;
  args: Record<string, unknown>;
  status: ToolAuditEntry['executionStatus'];
  ms: number;
}

export interface AgentTurn {
  role: 'user' | 'model';
  text: string;
}

export interface AgentResult {
  reply: string;
  toolsExecuted: ToolExecution[];
  iterations: number;
  latencyMs: number;
  model: string;
  stoppedReason: 'final_answer' | 'max_iterations';
}

/** Minimal LLM surface the loop needs (the real Gemini client, or a scripted fake in tests). */
export interface AgentLlm {
  readonly modelName: string;
  generate(contents: Content[]): Promise<Content>;
}
