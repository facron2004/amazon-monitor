export const reviewDocumentSchemaSql = `
CREATE TABLE IF NOT EXISTS competitor_review_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  marketplace TEXT NOT NULL,
  asin TEXT NOT NULL,
  document_type TEXT NOT NULL,
  external_id TEXT NOT NULL,
  rating REAL,
  reviewed_at TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  search_text TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_reference TEXT NOT NULL,
  authorization_reference TEXT,
  imported_at TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  embedding_model TEXT,
  embedding_json TEXT,
  UNIQUE(org_id, marketplace, asin, document_type, source_type, external_id)
);
CREATE INDEX IF NOT EXISTS idx_review_documents_scope
  ON competitor_review_documents(org_id, marketplace, source_type, asin, reviewed_at DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS competitor_review_fts USING fts5(
  title, content, search_text, content='competitor_review_documents', content_rowid='id', tokenize='unicode61'
);
CREATE TRIGGER IF NOT EXISTS competitor_review_fts_insert AFTER INSERT ON competitor_review_documents BEGIN
  INSERT INTO competitor_review_fts(rowid, title, content, search_text) VALUES(new.id, new.title, new.content, new.search_text);
END;
CREATE TRIGGER IF NOT EXISTS competitor_review_fts_delete AFTER DELETE ON competitor_review_documents BEGIN
  INSERT INTO competitor_review_fts(competitor_review_fts, rowid, title, content, search_text) VALUES('delete', old.id, old.title, old.content, old.search_text);
END;
CREATE TRIGGER IF NOT EXISTS competitor_review_fts_update AFTER UPDATE ON competitor_review_documents BEGIN
  INSERT INTO competitor_review_fts(competitor_review_fts, rowid, title, content, search_text) VALUES('delete', old.id, old.title, old.content, old.search_text);
  INSERT INTO competitor_review_fts(rowid, title, content, search_text) VALUES(new.id, new.title, new.content, new.search_text);
END;
`;
