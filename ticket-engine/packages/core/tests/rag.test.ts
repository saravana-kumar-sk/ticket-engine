import { jest } from '@jest/globals';
import {
  askSupportAssistant,
  chunkMarkdownDocument,
  PassThroughReranker,
  REFUSAL_MESSAGE,
  withRetry,
  withTimeout,
  type QueryExecutor,
  type RagLlmClient,
  type Reranker,
} from '../src/rag/index.js';

function makeVector(seed = 0.01): number[] {
  return Array.from({ length: 768 }, (_, i) => Number((seed + i * 0.0001).toFixed(6)));
}

describe('RAG Support Assistant', () => {
  describe('chunkMarkdownDocument', () => {
    it('splits tier-annotated markdown into isolated STANDARD, VIP, and ALL chunks', () => {
      const md = [
        '---',
        'ticket_tier: ALL',
        '---',
        '',
        '<!-- ticket_tier: STANDARD -->',
        'Standard tickets get 50% refund before 72h.',
        '',
        '<!-- ticket_tier: VIP -->',
        'VIP tickets get 100% refund before 24h.',
      ].join('\n');

      const chunks = chunkMarkdownDocument('refund_policy.md', md);
      expect(chunks).toHaveLength(2);
      expect(chunks[0]).toMatchObject({
        sourceDoc: 'refund_policy.md',
        chunkIndex: 0,
        ticketTier: 'STANDARD',
      });
      expect(chunks[1]).toMatchObject({
        sourceDoc: 'refund_policy.md',
        chunkIndex: 1,
        ticketTier: 'VIP',
      });
    });
  });

  describe('askSupportAssistant', () => {
    it('1. Valid semantic match ("get my money back" -> refund rule)', async () => {
      const db: QueryExecutor = {
        query: jest.fn(async () => ({
          rows: [
            {
              id: 'chunk-1',
              source_doc: 'refund_policy.md',
              ticket_tier: 'STANDARD',
              content:
                'Standard tier tickets are eligible for a 50% partial refund if cancelled at least 72 hours prior to the event.',
              cosine_similarity: 0.86,
              fts_score: 0.12,
              rrf_score: 0.032,
            },
          ],
        })),
      };

      const generateMock = jest.fn(
        async () =>
          'Standard tickets qualify for a 50% refund if cancelled at least 72 hours before the event (refund_policy.md).'
      );

      const llm: RagLlmClient = {
        embedQuery: jest.fn(async () => makeVector(0.02)),
        generateGroundedAnswer: generateMock,
      };

      const result = await askSupportAssistant('How do I get my money back?', 'STANDARD', {
        db,
        llm,
        reranker: new PassThroughReranker(),
      });

      expect(result.answer).toContain('50% refund');
      expect(result.answer).toContain('refund_policy.md');
      expect(result.citations).toHaveLength(1);
      expect(result.citations[0].sourceDoc).toBe('refund_policy.md');
      expect(result.retrievalMetrics.guardrailTriggered).toBe(false);
      expect(result.retrievalMetrics.topCosineSimilarity).toBe(0.86);
      expect(generateMock).toHaveBeenCalledTimes(1);
    });

    it('2. Exact code match ("ERR_SEAT_LOCK_409" via keyword search)', async () => {
      const dbQueryMock = jest.fn(async () => ({
        rows: [
          {
            id: 'chunk-lock-1',
            source_doc: 'seat_locking_and_idempotency.md',
            ticket_tier: 'ALL',
            content:
              'If another user attempts to book the same seats, the API rejects the request with HTTP 409 Conflict and error code ERR_SEAT_LOCK_409.',
            cosine_similarity: 0.78,
            fts_score: 0.95,
            rrf_score: 0.0328,
          },
        ],
      }));

      const llm: RagLlmClient = {
        embedQuery: jest.fn(async () => makeVector(0.03)),
        generateGroundedAnswer: jest.fn(
          async () =>
            'ERR_SEAT_LOCK_409 is an HTTP 409 Conflict returned when requested seats are locked by another booking session (seat_locking_and_idempotency.md).'
        ),
      };

      const result = await askSupportAssistant('What does ERR_SEAT_LOCK_409 mean?', undefined, {
        db: { query: dbQueryMock },
        llm,
        reranker: new PassThroughReranker(),
      });

      expect(dbQueryMock).toHaveBeenCalledWith(
        expect.stringContaining("plainto_tsquery('english', $2)"),
        expect.arrayContaining(['What does ERR_SEAT_LOCK_409 mean?', null, 15])
      );
      expect(result.answer).toContain('ERR_SEAT_LOCK_409');
      expect(result.citations[0].sourceDoc).toBe('seat_locking_and_idempotency.md');
      expect(result.retrievalMetrics.guardrailTriggered).toBe(false);
    });

    it('3. Out-of-scope guardrail rejection ("Can I bring my pet dog?" -> refuses without calling LLM)', async () => {
      const db: QueryExecutor = {
        query: jest.fn(async () => ({
          rows: [
            {
              id: 'chunk-low',
              source_doc: 'booking_faq.md',
              ticket_tier: 'ALL',
              content: 'Confirmed tickets are delivered immediately as encrypted QR passes.',
              cosine_similarity: 0.41,
              fts_score: 0.0,
              rrf_score: 0.0164,
            },
          ],
        })),
      };

      const generateMock = jest.fn(async () => 'Should never be called');
      const llm: RagLlmClient = {
        embedQuery: jest.fn(async () => makeVector(0.05)),
        generateGroundedAnswer: generateMock,
      };

      const result = await askSupportAssistant('Can I bring my pet dog?', undefined, {
        db,
        llm,
        reranker: new PassThroughReranker(),
      });

      expect(result.answer).toBe(REFUSAL_MESSAGE);
      expect(result.citations).toEqual([]);
      expect(result.retrievalMetrics.guardrailTriggered).toBe(true);
      expect(result.retrievalMetrics.topCosineSimilarity).toBe(0.41);
      expect(generateMock).not.toHaveBeenCalled();
    });

    it('4. Tier isolation (VIP refund query does not leak Standard refund eligibility)', async () => {
      const dbQueryMock = jest.fn(async (_sql: string, params?: unknown[]) => {
        const tierParam = params?.[2];
        const allRows = [
          {
            id: 'chunk-std',
            source_doc: 'refund_policy.md',
            ticket_tier: 'STANDARD',
            content: 'Standard tier tickets are eligible for a 50% partial refund before 72 hours.',
            cosine_similarity: 0.84,
            fts_score: 0.4,
            rrf_score: 0.031,
          },
          {
            id: 'chunk-vip',
            source_doc: 'refund_policy.md',
            ticket_tier: 'VIP',
            content: 'VIP tier tickets are eligible for a 100% full refund up to 24 hours prior to the event.',
            cosine_similarity: 0.89,
            fts_score: 0.45,
            rrf_score: 0.0328,
          },
        ];

        // Simulate PostgreSQL WHERE ($3::text IS NULL OR ticket_tier IN ($3::text, 'ALL'))
        const filtered = tierParam
          ? allRows.filter((r) => r.ticket_tier === tierParam || r.ticket_tier === 'ALL')
          : allRows;
        return { rows: filtered };
      });

      let capturedPrompt = '';
      const llm: RagLlmClient = {
        embedQuery: jest.fn(async () => makeVector(0.07)),
        generateGroundedAnswer: jest.fn(async (prompt: string) => {
          capturedPrompt = prompt;
          return 'VIP tickets are eligible for a 100% full refund up to 24 hours before the event (refund_policy.md).';
        }),
      };

      const rerankerSpy: Reranker = {
        name: 'spy-reranker',
        rerank: jest.fn(async (_q, candidates, topK = 3) => candidates.slice(0, topK)),
      };

      const result = await askSupportAssistant('What is my refund eligibility?', 'VIP', {
        db: { query: dbQueryMock },
        llm,
        reranker: rerankerSpy,
      });

      expect(dbQueryMock).toHaveBeenCalledWith(
        expect.stringContaining("WHERE ($3::text IS NULL OR ticket_tier IN ($3::text, 'ALL'))"),
        expect.arrayContaining(['VIP', 15])
      );
      expect(capturedPrompt).toContain('VIP tier tickets are eligible for a 100% full refund');
      expect(capturedPrompt).not.toContain('50% partial refund');
      expect(result.citations[0].ticketTier).toBe('VIP');
      expect(result.retrievalMetrics.rerankerUsed).toBe('spy-reranker');
    });
  });
});

describe('withRetry (transient Gemini errors)', () => {
  it('retries a 503 "high demand" error and then succeeds', async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(Object.assign(new Error('high demand'), { status: 503 }))
      .mockResolvedValueOnce('ok');
    await expect(withRetry(fn, 3, 1)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('does not retry a non-transient error (e.g. 400 bad request)', async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(Object.assign(new Error('bad request'), { status: 400 }));
    await expect(withRetry(fn, 3, 1)).rejects.toThrow('bad request');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('gives up after the attempt limit and rethrows the last error', async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(Object.assign(new Error('still busy'), { status: 503 }));
    await expect(withRetry(fn, 3, 1)).rejects.toThrow('still busy');
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

describe('withTimeout (slow Gemini calls)', () => {
  it('rejects with status 504 and aborts the call when it is too slow', async () => {
    let aborted = false;
    const slow = (signal: AbortSignal) =>
      new Promise<string>((resolve) => {
        signal.addEventListener('abort', () => { aborted = true; });
        setTimeout(() => resolve('late'), 200);
      });
    await expect(withTimeout(slow, 20)).rejects.toMatchObject({ status: 504 });
    expect(aborted).toBe(true);
  });

  it('returns the result when the call finishes in time', async () => {
    await expect(withTimeout(async () => 'fast', 200)).resolves.toBe('fast');
  });
});
