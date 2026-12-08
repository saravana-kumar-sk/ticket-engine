import { GoogleGenAI } from '@google/genai';
import { pool } from '../db.js';
import { createReranker, rerankChunks } from './reranker.js';
import type {
  Citation,
  Reranker,
  RetrievedChunk,
  SupportAnswer,
  TicketTier,
} from './types.js';

export const EMBEDDING_MODEL = 'gemini-embedding-001';
export const EMBEDDING_DIMENSIONS = 768;
export const GENERATION_MODEL =
  process.env.GEMINI_GENERATION_MODEL ?? 'gemini-3.5-flash-lite';
export const SIMILARITY_CUTOFF = Number(process.env.RAG_SIMILARITY_CUTOFF ?? 0.60);
export const HYBRID_TOP_K = 15;
export const RERANK_TOP_K = 3;
export const REFUSAL_MESSAGE =
  "I don't have that information in our booking policies.";

export const STRICT_SYSTEM_INSTRUCTION =
  "Answer ONLY using the provided policy context. Never extrapolate rules across ticket tiers. " +
  "If the Customer Ticket Tier is Unspecified and the context gives different rules for different tiers, " +
  "answer separately for each tier that appears in the context, labelling each one (e.g. 'Standard tickets: ...', 'VIP tickets: ...'). " +
  "Cite the `source_doc` for every claim. If the context does not explicitly answer the question, respond strictly with: 'I don't have that information in our booking policies.'";

export interface QueryExecutor {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<{ rows: T[] }>;
}

export interface RagLlmClient {
  embedQuery(question: string): Promise<number[]>;
  generateGroundedAnswer(prompt: string): Promise<string>;
}

export interface QueryServiceDeps {
  db?: QueryExecutor;
  llm?: RagLlmClient;
  reranker?: Reranker;
}

interface HybridSearchRow {
  id: string;
  source_doc: string;
  ticket_tier: TicketTier | null;
  content: string;
  cosine_similarity: number | string;
  fts_score: number | string;
  rrf_score: number | string;
}

const HYBRID_SEARCH_SQL = `
WITH filtered AS (
  SELECT
    id,
    source_doc,
    ticket_tier,
    content,
    1 - (embedding <=> $1::vector) AS cosine_similarity,
    ts_rank_cd(search_tsv, plainto_tsquery('english', $2)) AS fts_score
  FROM knowledge_chunks
  WHERE ($3::text IS NULL OR ticket_tier IN ($3::text, 'ALL'))
),
vector_ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (ORDER BY cosine_similarity DESC) AS vec_rank
  FROM filtered
),
fts_ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (ORDER BY fts_score DESC) AS fts_rank
  FROM filtered
  WHERE fts_score > 0
)
SELECT
  f.id,
  f.source_doc,
  f.ticket_tier,
  f.content,
  f.cosine_similarity,
  f.fts_score,
  (
    1.0 / (60 + v.vec_rank) +
    COALESCE(1.0 / (60 + ft.fts_rank), 0.0)
  ) AS rrf_score
FROM filtered f
INNER JOIN vector_ranked v ON v.id = f.id
LEFT JOIN fts_ranked ft ON ft.id = f.id
ORDER BY rrf_score DESC, f.cosine_similarity DESC
LIMIT $4;
`;

function formatVectorLiteral(values: number[]): string {
  return `[${values.join(',')}]`;
}

/** Model tried once the primary model keeps returning 429/503 ("high demand"). */
export const FALLBACK_GENERATION_MODEL =
  process.env.GEMINI_FALLBACK_MODEL ?? 'gemini-3.5-flash';

export const RETRYABLE_STATUS = new Set([429, 500, 503]);

/** Per-call time limits. The free Gemini tier can queue a request for 30 s+ under load. */
export const PRIMARY_TIMEOUT_MS = Number(process.env.GEMINI_PRIMARY_TIMEOUT_MS ?? 8000);
export const FALLBACK_TIMEOUT_MS = Number(process.env.GEMINI_FALLBACK_TIMEOUT_MS ?? 15000);
export const TIMEOUT_STATUS = 504;

/**
 * Runs fn with an AbortSignal and rejects with status 504 after ms.
 * 504 is deliberately NOT in RETRYABLE_STATUS: a slow model is skipped (go to the fallback),
 * not retried, so one slow call cannot cost 3 × the timeout.
 */
export async function withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(Object.assign(new Error(`Gemini call timed out after ${ms} ms`), { status: TIMEOUT_STATUS }));
    }, ms);
  });
  try {
    return await Promise.race([fn(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function errorStatus(err: unknown): number | undefined {
  const e = err as { status?: unknown; code?: unknown; message?: unknown };
  if (typeof e?.status === 'number') return e.status;
  if (typeof e?.code === 'number') return e.code;
  const m = typeof e?.message === 'string' ? e.message.match(/"code"\s*:\s*(\d{3})/) : null;
  return m ? Number(m[1]) : undefined;
}

/** Retries transient Gemini errors (429 / 500 / 503) with exponential backoff: 0.5s, 1s, 2s. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3, baseDelayMs = 500): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = errorStatus(err);
      if (status === undefined || !RETRYABLE_STATUS.has(status) || i === attempts - 1) break;
      await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** i));
    }
  }
  throw lastErr;
}

/** Error thrown when the LLM provider stays unavailable after retries (mapped to HTTP 503 by the APIs). */
export class LlmUnavailableError extends Error {
  readonly statusCode = 503;
  constructor(cause: unknown) {
    super('The AI model is busy right now (provider returned high demand). Please try again in a minute.');
    this.name = 'LlmUnavailableError';
    (this as { cause?: unknown }).cause = cause;
  }
}

function createDefaultLlmClient(apiKey = process.env.GEMINI_API_KEY): RagLlmClient {
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY environment variable is required');
  }

  const ai = new GoogleGenAI({ apiKey });

  return {
    async embedQuery(question: string): Promise<number[]> {
      let response;
      try {
        response = await withRetry(() =>
          ai.models.embedContent({
            model: EMBEDDING_MODEL,
            contents: question,
            config: {
              outputDimensionality: EMBEDDING_DIMENSIONS,
              taskType: 'RETRIEVAL_QUERY',
            },
          })
        );
      } catch (err) {
        if (RETRYABLE_STATUS.has(errorStatus(err) ?? 0)) throw new LlmUnavailableError(err);
        throw err;
      }

      const vector = response.embeddings?.[0]?.values;
      if (!vector || vector.length !== EMBEDDING_DIMENSIONS) {
        throw new Error(
          `Expected ${EMBEDDING_DIMENSIONS}-d query embedding, got ${vector?.length ?? 0}`
        );
      }
      return vector;
    },

    async generateGroundedAnswer(prompt: string): Promise<string> {
      const generate = (model: string, timeoutMs: number) =>
        withRetry(() =>
          withTimeout(
            (signal) =>
              ai.models.generateContent({
                model,
                contents: prompt,
                config: {
                  systemInstruction: STRICT_SYSTEM_INSTRUCTION,
                  temperature: 0.1,
                  abortSignal: signal,
                },
              }),
            timeoutMs
          )
        );

      let response;
      try {
        response = await generate(GENERATION_MODEL, PRIMARY_TIMEOUT_MS);
      } catch (err) {
        const status = errorStatus(err) ?? 0;
        // Overloaded (429/5xx) or too slow (504) → try the fallback model; anything else is a real error.
        if (!RETRYABLE_STATUS.has(status) && status !== TIMEOUT_STATUS) throw err;
        // Primary model overloaded: try the fallback model once (with its own retries).
        if (FALLBACK_GENERATION_MODEL && FALLBACK_GENERATION_MODEL !== GENERATION_MODEL) {
          try {
            response = await generate(FALLBACK_GENERATION_MODEL, FALLBACK_TIMEOUT_MS);
          } catch (fallbackErr) {
            // Whatever the fallback's failure (busy, retired model 404, …), the primary was overloaded,
            // so report "busy, retry later" (503) rather than a 500.
            throw new LlmUnavailableError(fallbackErr);
          }
        } else {
          throw new LlmUnavailableError(err);
        }
      }

      const text = response.text?.trim();
      return text && text.length > 0 ? text : REFUSAL_MESSAGE;
    },
  };
}

function buildGroundedPrompt(
  question: string,
  ticketTier: TicketTier | undefined,
  chunks: RetrievedChunk[]
): string {
  const tierLine = ticketTier
    ? `Customer Ticket Tier: ${ticketTier}`
    : 'Customer Ticket Tier: Unspecified';

  const contextBlocks = chunks
    .map(
      (chunk, idx) =>
        `[Context ${idx + 1}] source_doc="${chunk.sourceDoc}" ticket_tier="${chunk.ticketTier}"\n${chunk.content}`
    )
    .join('\n\n---\n\n');

  return `${tierLine}\n\nPolicy Context:\n${contextBlocks}\n\nCustomer Question: ${question}`;
}

function deduplicateCitations(chunks: RetrievedChunk[]): Citation[] {
  const byDoc = new Map<string, Citation>();
  for (const chunk of chunks) {
    const existing = byDoc.get(chunk.sourceDoc);
    if (!existing || chunk.cosineSimilarity > existing.cosineSimilarity) {
      byDoc.set(chunk.sourceDoc, {
        sourceDoc: chunk.sourceDoc,
        ticketTier: chunk.ticketTier,
        cosineSimilarity: Number(chunk.cosineSimilarity.toFixed(4)),
        ...(chunk.rerankScore !== undefined
          ? { rerankScore: Number(chunk.rerankScore.toFixed(4)) }
          : {}),
      });
    }
  }
  return Array.from(byDoc.values());
}

export interface PolicyContext {
  /** Top reranked chunks; empty when the guardrail fired. */
  chunks: RetrievedChunk[];
  citations: Citation[];
  topCosineSimilarity: number;
  candidateCount: number;
  guardrailTriggered: boolean;
  rerankerUsed: string;
}

/**
 * Retrieval only (no generation): hybrid search + similarity guardrail + rerank.
 * Used by askSupportAssistant and by the tool-calling agent's `search_policies` tool,
 * so the agent gets grounded policy text without a second LLM call.
 */
export async function retrievePolicyContext(
  question: string,
  ticketTier?: TicketTier,
  deps: QueryServiceDeps = {}
): Promise<PolicyContext> {
  const trimmedQuestion = question.trim();
  if (!trimmedQuestion) {
    throw new Error('Question must be a non-empty string');
  }
  const db: QueryExecutor = deps.db ?? pool;
  const llm: RagLlmClient = deps.llm ?? createDefaultLlmClient();
  const reranker: Reranker = deps.reranker ?? createReranker();

  const queryVector = await llm.embedQuery(trimmedQuestion);
  const tierFilter = ticketTier && ticketTier !== 'ALL' ? ticketTier : null;
  const { rows } = await db.query<HybridSearchRow>(HYBRID_SEARCH_SQL, [
    formatVectorLiteral(queryVector),
    trimmedQuestion,
    tierFilter,
    HYBRID_TOP_K,
  ]);
  const candidates: RetrievedChunk[] = rows.map((row) => ({
    id: row.id,
    sourceDoc: row.source_doc,
    ticketTier: row.ticket_tier ?? 'ALL',
    content: row.content,
    cosineSimilarity: Number(row.cosine_similarity),
    ftsScore: Number(row.fts_score),
    rrfScore: Number(row.rrf_score),
  }));
  const topCosineSimilarity = candidates.reduce(
    (max, c) => (c.cosineSimilarity > max ? c.cosineSimilarity : max),
    0
  );
  if (candidates.length === 0 || topCosineSimilarity < SIMILARITY_CUTOFF) {
    return {
      chunks: [],
      citations: [],
      topCosineSimilarity: Number(topCosineSimilarity.toFixed(4)),
      candidateCount: candidates.length,
      guardrailTriggered: true,
      rerankerUsed: 'none',
    };
  }
  const { chunks, rerankerUsed } = await rerankChunks(trimmedQuestion, candidates, RERANK_TOP_K, reranker);
  return {
    chunks,
    citations: deduplicateCitations(chunks),
    topCosineSimilarity: Number(topCosineSimilarity.toFixed(4)),
    candidateCount: candidates.length,
    guardrailTriggered: false,
    rerankerUsed,
  };
}

/**
 * Online Hybrid Retrieval + Reranking + Grounded Generation (Machine 2).
 */
export async function askSupportAssistant(
  question: string,
  ticketTier?: TicketTier,
  deps: QueryServiceDeps = {}
): Promise<SupportAnswer> {
  const startedAt = Date.now();
  const trimmedQuestion = question.trim();
  if (!trimmedQuestion) {
    throw new Error('Question must be a non-empty string');
  }

  const db: QueryExecutor = deps.db ?? pool;
  const llm: RagLlmClient = deps.llm ?? createDefaultLlmClient();
  const reranker: Reranker = deps.reranker ?? createReranker();

  // 1. Query Embedding
  const queryVector = await llm.embedQuery(trimmedQuestion);
  const vectorLiteral = formatVectorLiteral(queryVector);

  // Normalize tier filter: 'ALL' or undefined means no tier restriction
  const tierFilter =
    ticketTier && ticketTier !== 'ALL' ? ticketTier : null;

  // 2. Stage 1 — Hybrid Search in PostgreSQL (Top 15 Candidates via RRF)
  const { rows } = await db.query<HybridSearchRow>(HYBRID_SEARCH_SQL, [
    vectorLiteral,
    trimmedQuestion,
    tierFilter,
    HYBRID_TOP_K,
  ]);

  const candidates: RetrievedChunk[] = rows.map((row) => ({
    id: row.id,
    sourceDoc: row.source_doc,
    ticketTier: row.ticket_tier ?? 'ALL',
    content: row.content,
    cosineSimilarity: Number(row.cosine_similarity),
    ftsScore: Number(row.fts_score),
    rrfScore: Number(row.rrf_score),
  }));

  const topCosineSimilarity = candidates.reduce(
    (max, c) => (c.cosineSimilarity > max ? c.cosineSimilarity : max),
    0
  );

  // 3. Guardrail 1 — Similarity Cutoff (< 0.70 short-circuits without LLM call)
  if (candidates.length === 0 || topCosineSimilarity < SIMILARITY_CUTOFF) {
    return {
      answer: REFUSAL_MESSAGE,
      citations: [],
      retrievalMetrics: {
        topCosineSimilarity: Number(topCosineSimilarity.toFixed(4)),
        candidateCount: candidates.length,
        rerankedCount: 0,
        guardrailTriggered: true,
        rerankerUsed: 'none',
        latencyMs: Date.now() - startedAt,
      },
    };
  }

  // 4. Stage 2 — Reranking (Top 3 Verified Chunks)
  const { chunks: topChunks, rerankerUsed } = await rerankChunks(
    trimmedQuestion,
    candidates,
    RERANK_TOP_K,
    reranker
  );

  // 5. Stage 3 — Grounded Generation (gemini-2.5-flash)
  const prompt = buildGroundedPrompt(trimmedQuestion, ticketTier, topChunks);
  const answer = await llm.generateGroundedAnswer(prompt);
  const isRefusal = answer.trim() === REFUSAL_MESSAGE;

  return {
    answer,
    citations: isRefusal ? [] : deduplicateCitations(topChunks),
    retrievalMetrics: {
      topCosineSimilarity: Number(topCosineSimilarity.toFixed(4)),
      candidateCount: candidates.length,
      rerankedCount: topChunks.length,
      guardrailTriggered: false,
      rerankerUsed,
      latencyMs: Date.now() - startedAt,
    },
  };
}
