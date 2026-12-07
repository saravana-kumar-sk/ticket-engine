---
ticket_tier: ALL
---

# Seat Locking, Idempotency & Payment Timeouts

## Seat Locking and `ERR_SEAT_LOCK_409`

When a customer initiates a checkout session, the requested seats are placed in a temporary pessimistic/optimistic lock for **10 minutes** to prevent double-booking during concurrent traffic spikes.

If another user attempts to book the same seats or if a concurrent modification conflicts with an active seat lock, the API rejects the request with HTTP `409 Conflict` and error code `ERR_SEAT_LOCK_409`. Customers encountering `ERR_SEAT_LOCK_409` should wait 30 seconds and retry with available seats, or refresh the event seat map.

## Payment Timeouts

Customers must complete payment authorization within the **10-minute** seat lock window. If payment is not confirmed within 10 minutes:
1. The temporary seat lock automatically expires and seats are released back to the public inventory.
2. The pending booking transitions to `EXPIRED`.
3. Any delayed payment authorization received after expiration is automatically voided/reversed within 24 hours.

## Idempotency Keys

All `POST /api/v1/bookings` requests require an `Idempotency-Key` header (up to 128 characters). Retrying the exact same request payload with the same `Idempotency-Key` returns the original booking response with the `X-Idempotent-Replay: true` header without charging the customer twice or double-reserving seats.

Reusing an `Idempotency-Key` with a different `eventId` or `seatsBooked` payload is rejected with `422 Unprocessable Entity` / `409 Conflict` to protect against client-side request corruption.
