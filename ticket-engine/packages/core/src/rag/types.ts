export type TicketTier = 'STANDARD' | 'VIP' | 'ALL';

export interface DocumentChunk {
  sourceDoc: string;
  chunkIndex: number;
  ticketTier: TicketTier;
  content: string;
}

export interface RetrievedChunk {
  id: string;
  sourceDoc: string;
  ticketTier: TicketTier;
  content: string;
  cosineSimilarity: number;
  ftsScore: number;
  rrfScore: number;
  rerankScore?: number;
}

export interface Citation {
  sourceDoc: string;
  ticketTier: TicketTier;
  cosineSimilarity: number;
  rerankScore?: number;
}

export interface RetrievalMetrics {
  topCosineSimilarity: number;
  candidateCount: number;
  rerankedCount: number;
  guardrailTriggered: boolean;
  rerankerUsed: string;
  latencyMs: number;
}

export interface SupportAnswer {
  answer: string;
  citations: Citation[];
  retrievalMetrics: RetrievalMetrics;
}

export interface Reranker {
  readonly name: string;
  rerank(
    question: string,
    candidates: RetrievedChunk[],
    topK?: number
  ): Promise<RetrievedChunk[]>;
}
