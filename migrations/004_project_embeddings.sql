-- Week 4: Semantic Indexing
-- Enables pgvector and creates the per-project codebase embedding store used
-- by the agent's "librarian" (vector search) to auto-select relevant files.
--
-- Embeddings are produced by services/embedder.js using the local model
-- Xenova/all-MiniLM-L6-v2 (384-dim). This file is idempotent and safe to run
-- multiple times; database.js also applies the same DDL at boot.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS project_embeddings (
  id          SERIAL PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES user_projects(id) ON DELETE CASCADE,
  file_path   TEXT NOT NULL,
  chunk_text  TEXT NOT NULL,
  embedding   vector(384) NOT NULL,
  created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Fast approximate nearest-neighbour search over cosine distance.
CREATE INDEX IF NOT EXISTS "IDX_project_embeddings_embedding"
  ON project_embeddings USING hnsw (embedding vector_cosine_ops);

-- Scoped lookups (search / re-index / delete by project or file).
CREATE INDEX IF NOT EXISTS "IDX_project_embeddings_project"
  ON project_embeddings (project_id);
CREATE INDEX IF NOT EXISTS "IDX_project_embeddings_project_file"
  ON project_embeddings (project_id, file_path);
