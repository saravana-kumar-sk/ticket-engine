-- Enable pgvector extension
CREATE EXTENSION IF NOT EXISTS vector;

-- Create knowledge_chunks table for Hybrid RAG (pgvector + PostgreSQL FTS)
CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_doc TEXT NOT NULL,
  chunk_index INTEGER NOT NULL DEFAULT 0,
  ticket_tier TEXT CHECK (ticket_tier IS NULL OR ticket_tier IN ('STANDARD', 'VIP', 'ALL')),
  content TEXT NOT NULL,
  search_tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
  embedding vector(768) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_knowledge_chunks_doc_idx UNIQUE (source_doc, chunk_index)
);

-- GIN index for full-text keyword search
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_search_tsv
  ON knowledge_chunks USING GIN (search_tsv);

-- HNSW cosine similarity index for 768-d gemini-embedding-001 vectors
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_embedding_hnsw
  ON knowledge_chunks USING hnsw (embedding vector_cosine_ops);

-- B-tree index for metadata filtering by ticket_tier
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_ticket_tier
  ON knowledge_chunks (ticket_tier);
