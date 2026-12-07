import type { Reranker, RetrievedChunk } from './types.js';

interface CohereRerankResult {
  index: number;
  relevance_score: number;
}

interface CohereRerankResponse {
  results?: CohereRerankResult[];
}

/**
 * Reranks candidate chunks using Cohere's `/v2/rerank` HTTP API.
 */
export class CohereReranker implements Reranker {
  public readonly name = 'cohere-rerank-v3.5';

  constructor(
    private readonly apiKey: string,
    private readonly model = 'rerank-v3.5',
    private readonly endpoint = 'https://api.cohere.com/v2/rerank'
  ) {}

  async rerank(
    question: string,
    candidates: RetrievedChunk[],
    topK = 3
  ): Promise<RetrievedChunk[]> {
    if (candidates.length === 0) return [];

    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        query: question,
        documents: candidates.map((c) => c.content),
        top_n: Math.min(topK, candidates.length),
      }),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => response.statusText);
      throw new Error(`Cohere rerank failed (${response.status}): ${errorText}`);
    }

    const payload = (await response.json()) as CohereRerankResponse;
    const results = payload.results ?? [];

    return results
      .filter((r) => r.index >= 0 && r.index < candidates.length)
      .slice(0, topK)
      .map((r) => ({
        ...candidates[r.index],
        rerankScore: r.relevance_score,
      }));
  }
}

/**
 * Fallback reranker when COHERE_API_KEY is unset.
 * Preserves RRF ranking order and returns the top K candidates.
 */
export class PassThroughReranker implements Reranker {
  public readonly name = 'rrf-passthrough';

  async rerank(
    _question: string,
    candidates: RetrievedChunk[],
    topK = 3
  ): Promise<RetrievedChunk[]> {
    return [...candidates]
      .sort((a, b) => b.rrfScore - a.rrfScore || b.cosineSimilarity - a.cosineSimilarity)
      .slice(0, topK)
      .map((c) => ({
        ...c,
        rerankScore: c.rrfScore,
      }));
  }
}

/**
 * Selects CohereReranker if COHERE_API_KEY is configured, otherwise PassThroughReranker.
 */
export function createReranker(apiKey = process.env.COHERE_API_KEY): Reranker {
  if (apiKey && apiKey.trim().length > 0) {
    return new CohereReranker(apiKey.trim());
  }
  return new PassThroughReranker();
}

/**
 * Modular reranking entrypoint for Stage 2 retrieval.
 */
export async function rerankChunks(
  question: string,
  candidates: RetrievedChunk[],
  topK = 3,
  reranker: Reranker = createReranker()
): Promise<{ chunks: RetrievedChunk[]; rerankerUsed: string }> {
  const chunks = await reranker.rerank(question, candidates, topK);
  return { chunks, rerankerUsed: reranker.name };
}
