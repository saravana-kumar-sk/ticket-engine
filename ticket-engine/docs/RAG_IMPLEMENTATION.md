# RAG Support Assistant — Implementation Guide

This document describes the Retrieval-Augmented Generation (RAG) support assistant implemented inside the `ticket-engine` monorepo.

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph Machine1["Machine 1: Offline Ingestion"]
    Docs["/docs/policies/*.md"] --> Chunker["chunkMarkdownDocument() (~400 tokens, 50 overlap)"]
    Chunker --> EmbedBatch["gemini-embedding-001 (768-d)"]
    EmbedBatch --> Upsert["PostgreSQL Transaction (Upsert + Stale Cleanup)"]
  end

  subgraph Machine2["Machine 2: Online Retrieval & Generation"]
    Q["POST /api/v1/support/ask"] --> QEmbed["gemini-embedding-001 (768-d)"]
    QEmbed --> Hybrid["Hybrid Search (pgvector cosine + FTS via RRF, Top 15)"]
    Hybrid --> Guardrail{"Top Cosine >= 0.60?"}
    Guardrail -- No --> Refuse["Short-circuit Refusal (No LLM Call)"]
    Guardrail -- Yes --> Rerank["rerankChunks() (Cohere v3.5 or RRF Passthrough, Top 3)"]
    Rerank --> Gen["gemini-3.5-flash-lite → fallback gemini-3.5-flash (Strict Grounded System Prompt)"]
  end
```

---

## Directory Structure

```text
ticket-engine/
├── .env.example
├── docker-compose.yml
├── package.json
├── docs/
│   ├── RAG_IMPLEMENTATION.md
│   └── policies/
│       ├── booking_faq.md
│       ├── refund_policy.md
│       ├── seat_locking_and_idempotency.md
│       └── vip_passes.md
├── packages/core/
│   ├── jest.config.ts
│   ├── package.json
│   ├── tsconfig.json
│   ├── migrations/
│   │   └── 6_enable_rag_pgvector.sql
│   ├── src/rag/
│   │   ├── chunker.ts
│   │   ├── index.ts
│   │   ├── ingest.ts
│   │   ├── queryService.ts
│   │   ├── reranker.ts
│   │   └── types.ts
│   └── tests/
│       └── rag.test.ts
└── apps/
    ├── express-api/
    │   ├── Dockerfile
    │   └── src/routes/
    │       ├── index.js
    │       └── support.routes.js
    └── hapi-api/
        ├── Dockerfile
        └── src/routes/
            ├── index.js
            └── support.routes.js
```

---

## 1. Infrastructure & Database

- **Docker Compose (`docker-compose.yml`)**:
  - Upgraded the `postgres` service image to `pgvector/pgvector:0.8.7-pg17`.
  - Wired `GEMINI_API_KEY` and `COHERE_API_KEY` environment variables into `express-api` and `hapi-api`.
- **Migration (`packages/core/migrations/6_enable_rag_pgvector.sql`)**:
  - Idempotently enables `CREATE EXTENSION IF NOT EXISTS vector;`.
  - Creates `knowledge_chunks` with:
    - `id` (`UUID PRIMARY KEY DEFAULT gen_random_uuid()`)
    - `source_doc` (`TEXT NOT NULL`)
    - `chunk_index` (`INTEGER NOT NULL DEFAULT 0`, with `UNIQUE (source_doc, chunk_index)`)
    - `ticket_tier` (`TEXT` constrained to `'STANDARD'`, `'VIP'`, `'ALL'`, or `NULL`)
    - `content` (`TEXT NOT NULL`)
    - `search_tsv` (`TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', content)) STORED`)
    - `embedding` (`vector(768) NOT NULL`)
    - `created_at` (`TIMESTAMPTZ NOT NULL DEFAULT NOW()`)
  - Creates indexes:
    - GIN index `idx_knowledge_chunks_search_tsv` on `search_tsv`
    - HNSW cosine index `idx_knowledge_chunks_embedding_hnsw` (`vector_cosine_ops`) on `embedding`
    - B-tree index `idx_knowledge_chunks_ticket_tier` on `ticket_tier`

---

## 2. Machine 1: Offline Ingestion Pipeline

- **Chunker (`packages/core/src/rag/chunker.ts`)**:
  - `chunkMarkdownDocument(sourceDoc, markdown, options?)` parses YAML frontmatter (`ticket_tier`) and section-level `<!-- ticket_tier: STANDARD|VIP|ALL -->` markers so policies in the same file remain tier-isolated.
  - Recursively splits text (`\n\n`, `\n`, `. `, ` `, `""`) to ~400 tokens (~1600 chars) with ~50-token (~200-char) sliding overlap.
- **Ingestion (`packages/core/src/rag/ingest.ts`)**:
  - `ingestPolicies(options?)` reads `/docs/policies/*.md`, batch-embeds chunks (batch size 50) using `@google/genai` (`gemini-embedding-001`, `outputDimensionality: 768`), and upserts them inside a single PostgreSQL transaction (`withTransaction`).
  - Deletes stale trailing chunks (`chunk_index >= chunkCount`) per `source_doc` so re-ingestion stays idempotent.

---

## 3. Machine 2: Online Hybrid Retrieval, Reranking & Generation

Implemented in `packages/core/src/rag/queryService.ts` (`askSupportAssistant(question, ticketTier?, deps?)`):

1. **Query Embedding**: Embeds `question` with `gemini-embedding-001` (`outputDimensionality: 768`).
2. **Stage 1 — Hybrid Search (Top 15)**:
   - Single parameterized PostgreSQL query combining cosine similarity (`1 - (embedding <=> $1::vector)`) and Full-Text Search (`ts_rank_cd(search_tsv, plainto_tsquery('english', $2))`) fused via Reciprocal Rank Fusion (`1.0 / (60 + vec_rank) + COALESCE(1.0 / (60 + fts_rank), 0.0)`).
   - Applies `WHERE ($3::text IS NULL OR ticket_tier IN ($3::text, 'ALL'))` when `ticketTier` is `'STANDARD'` or `'VIP'`.
3. **Guardrail 1 — Similarity Cutoff**:
   - If no candidates are returned or `topCosineSimilarity < 0.60` (`SIMILARITY_CUTOFF`, override with `RAG_SIMILARITY_CUTOFF`), short-circuits immediately with `"I don't have that information in our booking policies."` (`citations: []`, `guardrailTriggered: true`) without calling the generation model.
4. **Stage 2 — Reranking (`packages/core/src/rag/reranker.ts`)**:
   - `rerankChunks(question, candidates, 3)` uses `CohereReranker` (`POST https://api.cohere.com/v2/rerank`, `rerank-v3.5`) when `COHERE_API_KEY` is set, or falls back to `PassThroughReranker` (RRF score order).
5. **Stage 3 — Grounded Generation**:
   - Calls `gemini-3.5-flash-lite` (`GEMINI_GENERATION_MODEL`, `temperature: 0.1`) with `STRICT_SYSTEM_INSTRUCTION` requiring answers strictly from the provided policy context and `source_doc` citations. When the tier is unspecified and rules differ by tier, the answer is split per tier (never mixed).
6. **Resilience (provider overload / slow responses)**:
   - `withRetry()` retries only transient errors (`429`, `500`, `503`) with exponential backoff (0.5 s, 1 s, 2 s); a `400` fails immediately.
   - `withTimeout()` cancels a call (AbortSignal) after `GEMINI_PRIMARY_TIMEOUT_MS` (default 8 s); a timeout (504) is not retried on the same model.
   - On overload or timeout, generation falls back once to `gemini-3.5-flash` (`GEMINI_FALLBACK_MODEL`, `GEMINI_FALLBACK_TIMEOUT_MS` default 15 s).
   - If everything fails, a typed `LlmUnavailableError` is mapped by both APIs to `HTTP 503` + `Retry-After: 30` (never a 500).

---

## 4. REST Endpoints & Tests

- **Express 5 (`apps/express-api/src/routes/support.routes.js`)**:
  - `POST /api/v1/support/ask` with Zod validation (`question`, optional `ticketTier`), `express-rate-limit` (30 requests / 15 min), returning `{ answer, citations, retrievalMetrics }`.
- **Hapi (`apps/hapi-api/src/routes/support.routes.js`)**:
  - `POST /api/v1/support/ask` with `@hapi/joi` validation returning `{ answer, citations, retrievalMetrics }`.
- **Jest Tests (`packages/core/tests/rag.test.ts`)**:
  - Covers tier-isolated markdown chunking, semantic refund retrieval, exact error code retrieval (`ERR_SEAT_LOCK_409`), `< 0.60` similarity guardrail rejection without LLM calls, `VIP` vs. `STANDARD` tier isolation, retry/backoff on transient errors, and timeout + abort of slow calls (10 tests).

---

## Running Locally

```bash
# 1. Configure environment variables
cp .env.example .env
# Set GEMINI_API_KEY (and optionally COHERE_API_KEY)

# 2. Build TypeScript core package
npm run build

# 3. Run unit tests
npm test --workspace=packages/core

# 4. Run database migrations & ingest policy docs (requires running pgvector Postgres)
npm run migrate
npm run rag:ingest
```
