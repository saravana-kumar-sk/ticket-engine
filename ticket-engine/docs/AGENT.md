# Tool-Calling Support Agent

A signed-in user can chat with an agent that answers questions about **their own bookings** and the
**booking policies**, and can cancel a booking with a policy-correct refund — with a server-enforced
confirmation step.

`POST /api/v1/agent/chat` (Express, JWT required) · UI: **Support assistant → 🤖 My bookings agent**

## How it works

```mermaid
sequenceDiagram
  participant U as User (JWT)
  participant API as Express /agent/chat
  participant L as Gemini (function calling)
  participant T as Tools (server)
  participant DB as PostgreSQL
  U->>API: "Can I cancel my Music Night booking?"
  API->>L: history + message + tool declarations
  L-->>API: functionCall list_my_bookings / get_booking_status
  API->>T: execute with userId from JWT (never from the LLM)
  T->>DB: SELECT … WHERE user_id = $jwtUser
  API->>L: functionResponse
  L-->>API: functionCall search_policies → RAG passages
  L-->>API: functionCall cancel_booking → refund QUOTE only
  API-->>U: "₹799 back (50%). Reply yes to confirm."
  U->>API: "yes" (new request)
  API->>L: … functionCall cancel_booking
  T->>DB: BEGIN; SELECT … FOR UPDATE; cancel; restore seats; audit; COMMIT
  API-->>U: "Cancelled. ₹799 refunded in 5–7 business days."
```

Bounded loop: at most `MAX_ITERATIONS = 5` model↔tool round-trips per message (`packages/core/src/agent/supportAgent.ts`).

## Tools (`packages/core/src/agent/tools.ts`)

| Tool | Kind | What it does |
|---|---|---|
| `search_policies` | read | Hybrid RAG retrieval (pgvector + full-text, RRF, similarity guardrail) — returns passages, no second LLM call (`retrievePolicyContext`) |
| `list_my_bookings` | read | The caller's bookings (so users need not know booking UUIDs) |
| `get_booking_status` | read | One booking: status, tier, seats, amount, event, date |
| `cancel_booking` | write | Two-step: 1st call stores a quote and returns `confirmation_required`; a call from a **later request** executes the cancellation |

## Safety guarantees (enforced in code, not just in the prompt)

- **Identity from the JWT only.** `userId` is injected by the server; ownership is part of every SQL
  `WHERE` clause, so another user's booking is simply "not found" (no existence leak).
- **Money is never computed by the LLM.** `services/refund.policy.js` encodes `docs/policies/refund_policy.md`
  (Standard 50 % ≥ 72 h; VIP 100 % ≥ 24 h, 80 % for 6–24 h; else non-refundable). The REST cancel
  endpoint uses the same function.
- **No same-turn cancellation.** The quote is stored in `agent_pending_cancellations` with the request id;
  execution requires a different (later) request, an unexpired quote (10 min) and an unchanged refund amount.
- **Non-refundable bookings are refused** by the tool even if the model tries to cancel them.
- **Transactional + idempotent.** `SELECT … FOR UPDATE` on the booking row, seats restored, `already_cancelled`
  on repeats.
- **Audit log.** Every tool call is written to `audit_logs` (`action = 'AGENT_TOOL_CALL'`, args, status).
- **Abuse limits.** 20 messages / 15 min per user (keyed by user id) + `AGENT_DAILY_LIMIT` global cap.
  Bad tool arguments / unknown tools are returned to the model as errors, never 500s.
- **Resilience.** Retries on 429/5xx, per-call timeout, fallback model, `503 + Retry-After` when the provider is down.

## Configuration

| Variable | Default |
|---|---|
| `GEMINI_AGENT_MODEL` / `GEMINI_AGENT_FALLBACK_MODEL` | `gemini-3.5-flash-lite` / `gemini-3.5-flash` |
| `GEMINI_AGENT_TIMEOUT_MS` | `15000` |
| `AGENT_RATE_LIMIT` | `20` per 15 min per user |
| `AGENT_DAILY_LIMIT` | falls back to `RAG_DAILY_LIMIT` |
| `AGENT_CONFIRM_TTL_MINUTES` | `10` |

## Tests

- `packages/core/tests/agent.test.ts` — scripted LLM + in-memory backend: multi-step reasoning (declines a
  non-refundable VIP booking without cancelling), two-step cancellation across requests, auth isolation
  (incl. prompt-injected user id), `MAX_ITERATIONS` stop, bad/unknown tool calls, refund-policy table.
- `packages/core/tests/agent.pg.test.ts` — real PostgreSQL: SQL ownership, not-eligible, quote → confirm →
  refund + seats restored, idempotent repeat, audit rows.

Run: `npm test --workspace=packages/core` (needs the local database with migrations applied).
