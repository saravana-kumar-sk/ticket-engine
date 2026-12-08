-- Up Migration
-- Tool-calling support agent: ticket tier + refund fields on bookings, and
-- server-side two-step confirmation for agent-initiated cancellations.

ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS ticket_tier TEXT NOT NULL DEFAULT 'STANDARD'
    CHECK (ticket_tier IN ('STANDARD', 'VIP')),
  ADD COLUMN IF NOT EXISTS refund_amount_paise INTEGER CHECK (refund_amount_paise IS NULL OR refund_amount_paise >= 0),
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;

-- A cancellation quote the agent showed the user. It can only be executed by a
-- LATER request (a new user turn) within its expiry, so the LLM can never cancel
-- in the same turn it first proposes the cancellation.
CREATE TABLE IF NOT EXISTS agent_pending_cancellations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  refund_amount_paise INTEGER NOT NULL CHECK (refund_amount_paise >= 0),
  refund_percent INTEGER NOT NULL CHECK (refund_percent BETWEEN 0 AND 100),
  reason TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  CONSTRAINT uq_agent_pending_user_booking UNIQUE (user_id, booking_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_pending_expires ON agent_pending_cancellations (expires_at);

-- Down Migration
DROP TABLE IF EXISTS agent_pending_cancellations;
ALTER TABLE bookings
  DROP COLUMN IF EXISTS cancellation_reason,
  DROP COLUMN IF EXISTS cancelled_at,
  DROP COLUMN IF EXISTS refund_amount_paise,
  DROP COLUMN IF EXISTS ticket_tier;
