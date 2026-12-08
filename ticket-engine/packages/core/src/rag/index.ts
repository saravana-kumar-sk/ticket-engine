export { chunkMarkdownDocument } from './chunker.js';
export type { ChunkerOptions } from './chunker.js';
export { ingestPolicies, resolveDefaultPoliciesDir } from './ingest.js';
export type { IngestOptions, IngestResult } from './ingest.js';
export {
  CohereReranker,
  PassThroughReranker,
  createReranker,
  rerankChunks,
} from './reranker.js';
export {
  askSupportAssistant,
  retrievePolicyContext,
  errorStatus,
  RETRYABLE_STATUS,
  TIMEOUT_STATUS,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  GENERATION_MODEL,
  HYBRID_TOP_K,
  REFUSAL_MESSAGE,
  RERANK_TOP_K,
  SIMILARITY_CUTOFF,
  STRICT_SYSTEM_INSTRUCTION,
  FALLBACK_GENERATION_MODEL,
  LlmUnavailableError,
  withRetry,
  withTimeout,
  PRIMARY_TIMEOUT_MS,
  FALLBACK_TIMEOUT_MS,
} from './queryService.js';
export type {
  PolicyContext,
  QueryExecutor,
  QueryServiceDeps,
  RagLlmClient,
} from './queryService.js';
export type {
  Citation,
  DocumentChunk,
  Reranker,
  RetrievalMetrics,
  RetrievedChunk,
  SupportAnswer,
  TicketTier,
} from './types.js';
