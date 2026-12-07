import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { withTransaction } from '../db.js';
import { chunkMarkdownDocument } from './chunker.js';
import type { DocumentChunk } from './types.js';

const EMBEDDING_MODEL = 'gemini-embedding-001';
const EMBEDDING_DIMENSIONS = 768;
const DEFAULT_BATCH_SIZE = 50;

export interface IngestOptions {
  docsDir?: string;
  batchSize?: number;
  apiKey?: string;
}

export interface IngestResult {
  filesProcessed: number;
  chunksUpserted: number;
}

function formatVectorLiteral(values: number[]): string {
  return `[${values.join(',')}]`;
}

async function embedBatch(
  ai: GoogleGenAI,
  texts: string[]
): Promise<number[][]> {
  const response = await ai.models.embedContent({
    model: EMBEDDING_MODEL,
    contents: texts,
    config: {
      outputDimensionality: EMBEDDING_DIMENSIONS,
      taskType: 'RETRIEVAL_DOCUMENT',
    },
  });

  const embeddings = response.embeddings ?? [];
  if (embeddings.length !== texts.length) {
    throw new Error(
      `Expected ${texts.length} embeddings from ${EMBEDDING_MODEL}, got ${embeddings.length}`
    );
  }

  return embeddings.map((e, idx) => {
    if (!e.values || e.values.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Invalid embedding dimensionality at index ${idx}: expected ${EMBEDDING_DIMENSIONS}, got ${e.values?.length ?? 0}`
      );
    }
    return e.values;
  });
}

/**
 * Resolves the default `/docs/policies` directory from the monorepo root.
 */
export function resolveDefaultPoliciesDir(): string {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  // packages/core/dist/rag -> repo root is ../../../../
  // packages/core/src/rag  -> repo root is ../../../../
  return path.resolve(__dirname, '../../../../docs/policies');
}

/**
 * Offline ingestion pipeline (Machine 1):
 * Reads Markdown policy docs, chunks them (~400 tokens, 50 overlap),
 * batch-embeds via gemini-embedding-001 (768d), and upserts into `knowledge_chunks`
 * inside a single PostgreSQL transaction.
 */
export async function ingestPolicies(
  options: IngestOptions = {}
): Promise<IngestResult> {
  const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY environment variable is required for ingestion');
  }

  const docsDir = options.docsDir ?? resolveDefaultPoliciesDir();
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const ai = new GoogleGenAI({ apiKey });

  const entries = await fs.readdir(docsDir, { withFileTypes: true });
  const markdownFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort();

  const allChunks: DocumentChunk[] = [];
  const maxChunkIndexByDoc = new Map<string, number>();

  for (const filename of markdownFiles) {
    const filePath = path.join(docsDir, filename);
    const markdown = await fs.readFile(filePath, 'utf8');
    const docChunks = chunkMarkdownDocument(filename, markdown);
    allChunks.push(...docChunks);
    maxChunkIndexByDoc.set(filename, docChunks.length);
  }

  if (allChunks.length === 0) {
    return { filesProcessed: markdownFiles.length, chunksUpserted: 0 };
  }

  const allEmbeddings: number[][] = [];
  for (let i = 0; i < allChunks.length; i += batchSize) {
    const batch = allChunks.slice(i, i + batchSize);
    const vectors = await embedBatch(
      ai,
      batch.map((c) => c.content)
    );
    allEmbeddings.push(...vectors);
  }

  await withTransaction(async (client: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => {
    for (let i = 0; i < allChunks.length; i++) {
      const chunk = allChunks[i];
      const vectorLiteral = formatVectorLiteral(allEmbeddings[i]);

      await client.query(
        `INSERT INTO knowledge_chunks (source_doc, chunk_index, ticket_tier, content, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)
         ON CONFLICT (source_doc, chunk_index)
         DO UPDATE SET
           ticket_tier = EXCLUDED.ticket_tier,
           content = EXCLUDED.content,
           embedding = EXCLUDED.embedding,
           created_at = NOW()`,
        [
          chunk.sourceDoc,
          chunk.chunkIndex,
          chunk.ticketTier,
          chunk.content,
          vectorLiteral,
        ]
      );
    }

    // Remove stale trailing chunks if an updated document shrunk
    for (const [sourceDoc, chunkCount] of maxChunkIndexByDoc.entries()) {
      await client.query(
        `DELETE FROM knowledge_chunks
         WHERE source_doc = $1 AND chunk_index >= $2`,
        [sourceDoc, chunkCount]
      );
    }
  });

  return {
    filesProcessed: markdownFiles.length,
    chunksUpserted: allChunks.length,
  };
}

// Allow running directly via `tsx src/rag/ingest.ts` or `node dist/rag/ingest.js`
const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  ingestPolicies()
    .then((result) => {
      console.log(
        `RAG ingestion complete: ${result.filesProcessed} files, ${result.chunksUpserted} chunks upserted.`
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error('RAG ingestion failed:', err);
      process.exit(1);
    });
}
