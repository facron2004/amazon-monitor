export const reviewEmbeddingSchemaSql = `
CREATE TABLE IF NOT EXISTS review_embedding_cache (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK(source_type IN ('synthetic', 'authorized_import')),
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dimension INTEGER NOT NULL CHECK(dimension BETWEEN 1 AND 4096),
  input_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('processing', 'ready', 'failed')),
  vector_json TEXT,
  lease_token TEXT,
  lease_expires_at TEXT,
  error_code TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, source_type, provider_id, model, dimension, input_hash),
  UNIQUE(org_id, id)
);
CREATE TABLE IF NOT EXISTS review_embedding_indexes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document_id INTEGER NOT NULL,
  document_content_hash TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dimension INTEGER NOT NULL,
  schema_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('processing', 'indexed', 'failed')),
  chunk_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(org_id, document_id) REFERENCES competitor_review_documents(org_id, id) ON DELETE CASCADE,
  UNIQUE(org_id, document_id, document_content_hash, provider_id, model, dimension, schema_version),
  UNIQUE(org_id, id)
);
CREATE INDEX IF NOT EXISTS idx_review_embedding_current ON review_embedding_indexes(org_id, document_id, document_content_hash, provider_id, model, dimension, schema_version);
CREATE TABLE IF NOT EXISTS review_embedding_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL,
  index_id INTEGER NOT NULL,
  chunk_index INTEGER NOT NULL,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL CHECK(end_offset > start_offset),
  input_hash TEXT NOT NULL,
  cache_id INTEGER NOT NULL,
  FOREIGN KEY(org_id, index_id) REFERENCES review_embedding_indexes(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY(org_id, cache_id) REFERENCES review_embedding_cache(org_id, id),
  UNIQUE(index_id, chunk_index)
);
CREATE TABLE IF NOT EXISTS review_embedding_calls (
  id TEXT PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dimension INTEGER NOT NULL,
  purpose TEXT NOT NULL,
  input_count INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  status TEXT NOT NULL,
  input_tokens INTEGER,
  total_tokens INTEGER,
  usd_per_million_input_tokens REAL,
  estimated_cost_usd REAL,
  error_code TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_review_embedding_calls_org ON review_embedding_calls(org_id, source_type, started_at DESC);
`;
