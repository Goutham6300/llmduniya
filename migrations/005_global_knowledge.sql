-- Week 5: Global Security Knowledge Base
-- Stores known CVEs / OWASP rules as embeddings so the agent's Security Audit
-- Mode can recognise vulnerabilities semantically (not just name match).
--
-- Embeddings come from services/embedder.js (Xenova/all-MiniLM-L6-v2, 384-dim).
-- Seeded by scripts/seed-cves.js. Idempotent; database.js also applies this DDL
-- at boot.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS global_knowledge (
  id          SERIAL PRIMARY KEY,
  cve_id      TEXT UNIQUE,
  description TEXT NOT NULL,
  severity    TEXT,
  embedding   vector(384) NOT NULL
);

-- Fast approximate nearest-neighbour search over cosine distance.
CREATE INDEX IF NOT EXISTS "IDX_global_knowledge_embedding"
  ON global_knowledge USING hnsw (embedding vector_cosine_ops);
