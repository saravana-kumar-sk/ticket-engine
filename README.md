# ticket-engine

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Express](https://img.shields.io/badge/Express-5-black?logo=express)](https://expressjs.com/)
[![Hapi](https://img.shields.io/badge/Hapi-v21-orange)](https://hapi.dev/)

> **A production-grade event-ticketing monorepo** featuring two independent REST APIs, a shared business-logic core, pessimistic locking to prevent oversell, and an idempotency layer for safe retries — all running on Node.js 22 + PostgreSQL 16.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                        ticket-engine monorepo                        │
│                                                                     │
│  ┌──────────────────┐              ┌──────────────────────────────┐ │
│  │  apps/express-api│              │      apps/hapi-api           │ │
│  │  (Express 5)     │              │      (Hapi v21)              │ │
│  │  Port 3000       │              │      Port 3001               │ │
│  │                  │              │                              │ │
│  │  Public Customer │              │  Internal Partner/Admin      │ │
│  │  Booking API     │              │  Portal API                  │ │
│  │                  │              │                              │ │
│  │  • Zod           │              │  • Joi validation            │ │
│  │  • Helmet/CORS   │              │  • Hapi auth strategy        │ │
│  │  • Rate Limit    │              │  • Boom error translation    │ │
│  │  • Swagger/OAS3  │              │  • ORGANIZER/ADMIN RBAC      │ │
│  │  • pino-http     │              │  • Analytics routes          │ │
│  └────────┬─────────┘              └───────────────┬──────────────┘ │
│           │                                        │                │
│           └──────────────┬─────────────────────────┘                │
│                          │                                          │
│                 ┌────────▼─────────┐                                │
│                 │  packages/core   │                                │
│                 │  (@ticket-engine/│                                │
│                 │   core)          │                                │
│                 │                  │                                │
│                 │  • pg Pool       │                                │
│                 │  • withTransaction│                               │
│                 │  • DomainError   │                                │
│                 │  • JWT/bcrypt    │                                │
│                 │  • auth.service  │                                │
│                 │  • event.service │                                │
│                 │  • booking.service│                               │
│                 │  • migrations    │                                │
│                 └────────┬─────────┘                                │
│                          │                                          │
│                 ┌────────▼─────────┐                                │
│                 │   PostgreSQL 16  │                                │
│                 │                  │                                │
│                 │  • users         │                                │
│                 │  • events        │                                │
│                 │  • bookings      │                                │
│                 │  • idempotency   │                                │
│                 │  • audit_logs    │                                │
│                 └──────────────────┘                                │
└─────────────────────────────────────────────────────────────────────┘
```

Both APIs share **zero duplicated business logic**. All database access, domain validation, and service calls live exclusively in `packages/core`. The two apps are thin HTTP adapters: they parse requests, enforce HTTP-layer concerns (auth headers, rate limiting, schema validation), call core services, and format responses.

---

## Prerequisites

| Requirement | Version | Notes |
|-------------|---------|-------|
| **Node.js** | `>= 22` | Required for native `--test` runner and built-in `crypto` |
| **PostgreSQL** | `16` | Uses `CHECK (available_seats >= 0)` and advisory locks |
| **npm** | `>= 10` | Workspace support for monorepo |
| **Docker** | any recent | *Optional* — for the one-liner Postgres setup and `docker-compose` |

---

## Quick Start

### Without Docker Compose (manual)

```bash
# 1. Clone and install
git clone <repo>
cd ticket-engine
cp .env.example .env
# Edit .env with your values

# 2. Start PostgreSQL (Docker)
docker run -d \
  --name ticket-postgres \
  -e POSTGRES_USER=ticket \
  -e POSTGRES_PASSWORD=ticket \
  -e POSTGRES_DB=ticketdb \
  -p 5432:5432 \
  postgres:16-alpine

# 3. Install all dependencies
npm install

# 4. Run migrations
DATABASE_URL=postgres://ticket:ticket@localhost:5432/ticketdb npm run migrate

# 5. Start Express API (port 3000)
npm run dev:express

# 6. Start Hapi API (port 3001)
npm run dev:hapi
```

Both APIs start with `--watch` so they reload automatically on file changes.

---

## Docker Compose

The fastest way to run the full stack (Postgres + both APIs):

```bash
docker-compose up --build
```

This starts three containers:

| Container | Port | Description |
|-----------|------|-------------|
| `ticket-postgres` | 5432 | PostgreSQL 16-alpine with health check |
| `ticket-express` | 3000 | Express API (auto-migrates on start) |
| `ticket-hapi` | 3001 | Hapi API |

To stop and remove containers:

```bash
docker-compose down -v   # -v also removes the pgdata volume
```

---

## API Reference

### Express API — Public Customer Booking API (`http://localhost:3000`)

Base path: `/api/v1`

#### Authentication Routes

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/v1/auth/register` | None | Register a new user. Body: `{ name, email, password, role? }`. Role defaults to `CUSTOMER`; pass `ORGANIZER` to create an organizer account. Returns `{ token, user }`. |
| `POST` | `/api/v1/auth/login` | None | Log in with email + password. Returns `{ token, user }`. |

#### Events Routes

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/api/v1/events` | None | List all upcoming events (paginated). Query params: `page`, `limit` (max 100). |
| `GET` | `/api/v1/events/:id` | None | Fetch a single event by ID. |
| `POST` | `/api/v1/events` | JWT · ORGANIZER or ADMIN | Create a new event. Body: `{ title, venue, eventDate (ISO8601), totalSeats, pricePaise }`. |
| `PATCH` | `/api/v1/events/:id` | JWT · ORGANIZER (owner) or ADMIN | Partially update an event's details. |

#### Bookings Routes

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/v1/bookings` | JWT · any role | Create a booking. **Requires** `Idempotency-Key` header. Body: `{ eventId, seatsBooked }`. Returns `201` on creation, `200` on replay. |
| `GET` | `/api/v1/bookings/my` | JWT · any role | List the authenticated user's bookings (paginated). |
| `DELETE` | `/api/v1/bookings/:id` | JWT · owner or ADMIN | Cancel a booking and restore seats to the event. |

#### System

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | None | Liveness probe — returns `{ status: "ok" }`. |
| `GET` | `/docs` | None | Swagger UI (OpenAPI 3.0 spec). |

---

### Hapi API — Internal Partner/Admin Portal (`http://localhost:3001`)

Base path: `/api/v1`

#### Authentication Routes

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/v1/auth/register` | None | Register a user (supports `CUSTOMER`, `ORGANIZER` roles). |
| `POST` | `/api/v1/auth/login` | None | Log in and receive a JWT. |

#### Events & Inventory Routes

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/api/v1/events` | None | List all upcoming events (paginated). Query params: `page`, `limit`. |
| `GET` | `/api/v1/events/{id}` | None | Fetch a single event by ID. |
| `POST` | `/api/v1/events` | JWT · Scope: `ORGANIZER`, `ADMIN` | Create a new event. Payload validated with Joi. |
| `PATCH` | `/api/v1/events/{id}` | JWT · Scope: `ORGANIZER` (owner), `ADMIN` | Partially update event details. |

#### Admin & Analytics Routes

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/api/v1/admin/analytics` | JWT · Scope: `ORGANIZER`, `ADMIN` | Fetch inventory and revenue analytics per event. |
| `GET` | `/api/v1/admin/audit-logs` | JWT · Scope: `ADMIN` | Query system audit trail with filtering by `entityType` and `actorId`. |
| `GET` | `/api/v1/admin/users` | JWT · Scope: `ADMIN` | List platform users filtered by role. |

> The Hapi API uses Hapi's native auth plugin (`@hapi/hapi` scheme/strategy) with route-level `auth: { strategy: 'jwt', scope: ['ORGANIZER', 'ADMIN'] }`. Errors are translated to Boom HTTP-friendly responses via the `onPreResponse` extension.

---

## Concurrency & Oversell Prevention

Ticket engines face a classic race condition: two requests simultaneously reading `available_seats = 1` will both believe they can book, resulting in `-1` seats (oversold).

ticket-engine eliminates this with a **three-layer defence**:

### 1. Pessimistic Row-Level Locking (`SELECT FOR UPDATE`)

When a booking request arrives, the first SQL statement inside the transaction is:

```sql
SELECT id, available_seats, price_paise
FROM events
WHERE id = $1
FOR UPDATE;
```

`FOR UPDATE` acquires an **exclusive row lock** on the event row for the duration of the transaction. Any other concurrent transaction attempting the same `SELECT … FOR UPDATE` on the same event will **block** until the first transaction commits or rolls back. This serialises all booking attempts for a given event at the database level.

### 2. PostgreSQL CHECK Constraint

The `events` table is created with:

```sql
ALTER TABLE events
  ADD CONSTRAINT events_available_seats_non_negative
  CHECK (available_seats >= 0);
```

Even if a bug bypassed the application-level check, the database will raise an error and roll back the transaction before `available_seats` could go negative. This is an unconditional safety net.

### 3. ACID Transaction Guarantees

The entire booking flow — idempotency check → lock → seat validation → seat decrement → booking insert → audit log → idempotency store — executes inside a single `BEGIN … COMMIT` transaction. If any step fails, the entire unit is rolled back atomically.

### Why 25 concurrent requests with 5 seats → exactly 5 succeed

Given an event with `available_seats = 5` and 25 simultaneous `POST /bookings` requests:

1. PostgreSQL accepts all 25 connection requests.
2. Each begins a transaction and issues `SELECT … FOR UPDATE`.
3. Only **one** acquires the lock; the other 24 queue behind it.
4. The first transaction decrements `available_seats` to 4 and commits — releasing the lock.
5. The next transaction acquires the lock, sees `available_seats = 4`, proceeds, commits.
6. This repeats until `available_seats = 0`.
7. The 6th transaction acquires the lock, checks `0 < 1`, and throws `DomainError('Only 0 seat(s) available', 409)` — rolled back.
8. Transactions 7–25 do the same: each acquires the lock, sees 0, and fails with `409 Conflict`.

**Result**: exactly 5 bookings confirmed, 20 requests return `409`. No oversell, no lost update, no phantom read.

---

## Idempotency

Network failures mean clients cannot know whether a request succeeded. Without idempotency, retrying a failed booking could double-charge a customer. ticket-engine solves this with a **client-controlled idempotency key**.

### How it works

1. **Client sends** an `Idempotency-Key: <uuid>` header with every `POST /bookings` request.
2. The server computes a **SHA-256 hash** of the canonicalized request body (`{ eventId, seatsBooked, userId }`):
   ```js
   const requestHash = crypto
     .createHash('sha256')
     .update(JSON.stringify({ eventId, seatsBooked, userId }))
     .digest('hex');
   ```
3. Inside the booking transaction, the server checks the `idempotency_keys` table for the key **before** doing any work.
4. **Cache miss** (new request): proceed with the full booking flow, then store `(key, userId, requestHash, responseStatus, responseBody)` in the table.
5. **Cache hit — same payload**: return the stored response body immediately with no database side-effects, plus the header `X-Idempotent-Replay: true` and HTTP `200`.
6. **Cache hit — different payload** (key reuse abuse): throw `DomainError('Idempotency key reused with different request payload', 422)`.

### Key properties

| Property | Detail |
|----------|--------|
| Header name | `Idempotency-Key` |
| Max length | 128 characters |
| Hash algorithm | SHA-256 (hex digest) |
| Replay indicator | `X-Idempotent-Replay: true` response header |
| Payload mismatch | `422 Unprocessable Entity` |
| Storage | `idempotency_keys` PostgreSQL table |
| Scope | Per-user (key + userId combination) |

### Example flow

```
# First request
POST /api/v1/bookings
Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000
→ 201 Created  { booking: { id: 42, ... } }

# Network glitch — client retries with same key
POST /api/v1/bookings
Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000
→ 200 OK  { booking: { id: 42, ... } }
   X-Idempotent-Replay: true      ← safe replay

# Same key, different body → rejected
POST /api/v1/bookings
Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000
{ "eventId": 99, "seatsBooked": 2 }   ← different payload
→ 422 Unprocessable Entity
```

---

## Running Tests

Tests use Node.js's built-in `node:test` runner (no external test framework needed).

```bash
# Run all integration + concurrency tests
DATABASE_URL=postgres://ticket:ticket@localhost:5432/ticketdb \
JWT_SECRET=test_secret_at_least_64_chars_long_for_testing_purposes_ok \
  npm test

# Run specific test file
DATABASE_URL=postgres://ticket:ticket@localhost:5432/ticketdb \
JWT_SECRET=test_secret_at_least_64_chars_long_for_testing_purposes_ok \
  node --test apps/express-api/tests/concurrency.test.js
```

> [!IMPORTANT]
> Tests run against a **real PostgreSQL database**. Set `DATABASE_URL` to a test database, not production.

### What the concurrency test verifies

The concurrency test fires **25 simultaneous booking requests** against an event that has exactly **5 available seats**, then asserts:

- Exactly 5 responses have status `201 Created`
- Exactly 20 responses have status `409 Conflict`
- The event's `available_seats` is `0` after the test
- No booking has been created with a negative seat count

---

## Benchmark Instructions

Use [`autocannon`](https://github.com/mcollina/autocannon) for HTTP load testing:

```bash
npm install -g autocannon
```

### Benchmark the booking endpoint

> [!NOTE]
> Replace `TOKEN` with a valid JWT (from `POST /api/v1/auth/login`) and `EVENT_ID` with an existing event ID that has available seats.

```bash
# Benchmark booking endpoint (replace TOKEN and EVENT_ID)
autocannon -c 100 -d 30 \
  -H "Authorization: Bearer TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: bench-$(date +%s%N)" \
  -b '{"eventId":1,"seatsBooked":1}' \
  -m POST \
  http://localhost:3000/api/v1/bookings
```

### Benchmark the events list (read-heavy)

```bash
autocannon -c 200 -d 30 http://localhost:3000/api/v1/events
```

### Interpreting results

| Metric | What to look for |
|--------|-----------------|
| **Requests/sec** | Throughput; expect 300–1000 req/s on a local machine |
| **Latency p99** | Tail latency; `SELECT FOR UPDATE` serialisation will inflate this under high concurrency |
| **Errors** | `409` responses are expected (seats exhausted), not bugs |
| **Timeouts** | High timeouts indicate the connection pool is exhausted — tune `DATABASE_URL` pool settings |

---

## Project Structure

```
ticket-engine/
├── package.json                   # Root — npm workspaces, top-level scripts
├── .env.example                   # Environment variable template
├── .gitignore
├── docker-compose.yml             # Full-stack Docker orchestration
│
├── apps/
│   ├── express-api/               # Public Customer Booking API (port 3000)
│   │   ├── package.json
│   │   ├── Dockerfile
│   │   ├── src/
│   │   │   ├── server.js          # HTTP server bootstrap, pg pool init
│   │   │   ├── app.js             # Express app factory (middleware stack)
│   │   │   ├── middleware/
│   │   │   │   ├── auth.middleware.js    # requireAuth / requireRole
│   │   │   │   ├── error.handler.js     # Global error → HTTP response
│   │   │   │   └── validate.js          # Zod schema validation wrapper
│   │   │   └── routes/
│   │   │       ├── index.js             # Router mounting
│   │   │       ├── auth.routes.js       # POST /auth/register, /auth/login
│   │   │       ├── events.routes.js     # GET/POST/PATCH /events
│   │   │       └── bookings.routes.js   # POST/GET/DELETE /bookings
│   │   └── tests/
│   │       ├── concurrency.test.js      # 25-concurrent-requests oversell test
│   │       └── idempotency.test.js      # Key reuse & replay test
│   │
│   └── hapi-api/                  # Internal Partner/Admin Portal (port 3001)
│       ├── package.json
│       ├── Dockerfile
│       └── src/
│           ├── server.js          # Hapi server bootstrap
│           ├── plugins/
│           │   └── auth.plugin.js       # JWT auth strategy registration
│           ├── extensions/
│           │   └── on-pre-response.js   # Boom error translation
│           └── routes/
│               ├── index.js
│               ├── auth.routes.js       # POST /auth/register, /auth/login
│               ├── events.routes.js     # GET/POST/PATCH /events
│               └── admin.routes.js      # Analytics, audit-logs, users (RBAC)
│
└── packages/
    └── core/                      # Shared business logic (@ticket-engine/core)
        ├── package.json
        ├── src/
        │   ├── index.js           # Barrel export
        │   ├── db.js              # pg Pool + withTransaction helper
        │   ├── errors.js          # DomainError(message, statusCode)
        │   ├── auth.utils.js      # bcryptjs helpers + JWT sign/verify
        │   └── services/
        │       ├── auth.service.js      # register(), login()
        │       ├── event.service.js     # listEvents(), getEvent(), createEvent(), updateEvent()
        │       └── booking.service.js   # createBooking(), cancelBooking(), listUserBookings()
        └── migrations/            # node-pg-migrate migration files
            ├── 1_create_users.js
            ├── 2_create_events.js        # includes CHECK (available_seats >= 0)
            ├── 3_create_bookings.js
            ├── 4_create_idempotency_keys.js
            └── 5_create_audit_logs.js
```

---

## Environment Variables

Copy `.env.example` to `.env` and fill in your values before starting either API.

| Variable | Default (example) | Required | Description |
|----------|------------------|----------|-------------|
| `DATABASE_URL` | `postgres://ticket:ticket@localhost:5432/ticketdb` | ✅ Yes | PostgreSQL connection string. Used by both APIs and the migration runner. |
| `JWT_SECRET` | `change_me_to_a_long_random_secret_at_least_64_chars` | ✅ Yes | HMAC-SHA256 secret for signing JWTs. Must be at least 64 characters in production. |
| `JWT_EXPIRES_IN` | `7d` | No | JWT expiry. Accepts any value valid for the `jsonwebtoken` library (e.g. `1h`, `7d`). |
| `BCRYPT_ROUNDS` | `12` | No | bcrypt cost factor. `12` is a sensible production default; use `10` for faster tests. |
| `PORT_EXPRESS` | `3000` | No | Port the Express API listens on. |
| `PORT_HAPI` | `3001` | No | Port the Hapi API listens on. |
| `NODE_ENV` | `development` | No | Set to `production` to disable pretty-printing logs and enable production error responses. |

> [!CAUTION]
> Never commit a real `.env` file to version control. The `.gitignore` excludes it, but always verify before pushing.

---

## Tech Stack

### Runtime

| Package | Version | Why it was chosen |
|---------|---------|-------------------|
| **Node.js** | ≥ 22 | Built-in `node:test` runner eliminates Jest/Mocha; `crypto` module has native SHA-256; `--watch` replaces nodemon |
| **PostgreSQL** | 16 | Row-level locking (`SELECT FOR UPDATE`), `CHECK` constraints, ACID transactions, `RETURNING` clauses — all essential for the booking engine |

### Express API (`apps/express-api`)

| Package | Version | Why it was chosen |
|---------|---------|-------------------|
| **express** | ^5 | Express 5 is the current stable release with async error propagation built in — no need for `express-async-errors` |
| **zod** | ^3 | TypeScript-first schema validation with excellent error messages; generates OpenAPI schemas; validates body, query, and params uniformly via the `validate` middleware |
| **helmet** | ^8 | Sets security-relevant HTTP headers (CSP, HSTS, X-Frame-Options, etc.) with one line |
| **cors** | ^2 | Configures Cross-Origin Resource Sharing so browsers can reach the API |
| **express-rate-limit** | ^7 | In-memory sliding-window rate limiter; prevents abuse on public booking routes |
| **pino** / **pino-http** | ^9 / ^10 | Structured JSON logging at ~5× the throughput of `console.log`; `pino-http` auto-logs every request with latency and status code |
| **swagger-ui-express** | ^5 | Serves interactive OpenAPI 3.0 docs at `/docs` from a spec object |
| **supertest** | ^7 (dev) | Makes HTTP assertions against the Express app without binding a real port |

### Hapi API (`apps/hapi-api`)

| Package | Version | Why it was chosen |
|---------|---------|-------------------|
| **@hapi/hapi** | ^21 | Hapi's plugin system and built-in input validation lifecycle make it well-suited for internal APIs that require strict contract enforcement |
| **@hapi/joi** | ^17 | Hapi's native validation library; integrates with the `validate.payload` / `validate.params` lifecycle hooks |
| **@hapi/boom** | ^10 | Converts thrown errors into properly shaped HTTP error responses; the `onPreResponse` extension intercepts all errors and formats them consistently |

### Shared Core (`packages/core`)

| Package | Version | Why it was chosen |
|---------|---------|-------------------|
| **pg** | ^8 | The standard, battle-tested Node.js PostgreSQL client. The `Pool` class manages connection pooling; individual `PoolClient` objects enable explicit transaction control (`BEGIN` / `COMMIT` / `ROLLBACK`) |
| **jsonwebtoken** | ^9 | HMAC-SHA256 JWT signing and verification; compact, widely-audited, no external key-management required for this use-case |
| **bcryptjs** | ^2 | Pure-JS bcrypt implementation — no native bindings to compile, making Docker builds faster and cross-platform; configurable cost factor for balancing security and performance |

### Infrastructure

| Tool | Why it was chosen |
|------|-------------------|
| **node-pg-migrate** | Lightweight SQL/JS migration runner that integrates with npm scripts; migrations are plain JS files that export `up` and `down` functions |
| **Docker / docker-compose** | Reproducible local development environment; the `healthcheck` on the postgres service ensures the APIs only start after the database is ready |
| **npm workspaces** | Native monorepo support — `npm install` from the root installs all workspace dependencies; `npm run dev --workspace=apps/express-api` runs workspace-scoped scripts |

---

## Contributing

1. Fork the repo and create a feature branch.
2. Ensure all tests pass: `npm test`.
3. Keep business logic in `packages/core` — the app layers must remain thin HTTP adapters.
4. Run `docker-compose up --build` to verify the full stack before opening a PR.

---

## License

MIT © ticket-engine contributors
