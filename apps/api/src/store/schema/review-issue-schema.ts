export const reviewIssueSchemaSql = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_review_document_org_identity ON competitor_review_documents(org_id, id);
CREATE TABLE IF NOT EXISTS review_issue_annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document_id INTEGER NOT NULL,
  document_content_hash TEXT NOT NULL,
  taxonomy_version TEXT NOT NULL,
  issue_code TEXT NOT NULL CHECK(issue_code IN ('water_leak', 'noise', 'ice_quality', 'cleaning', 'durability', 'shipping', 'setup', 'other')),
  polarity TEXT NOT NULL CHECK(polarity IN ('complaint', 'praise', 'neutral', 'unclear')),
  evidence_quote TEXT NOT NULL CHECK(length(evidence_quote) BETWEEN 1 AND 1000),
  confidence REAL CHECK(confidence IS NULL OR confidence BETWEEN 0 AND 1),
  labeling_method TEXT NOT NULL CHECK(labeling_method IN ('rule', 'model', 'human')),
  model_id TEXT,
  reviewed_by INTEGER REFERENCES users(id),
  revision INTEGER NOT NULL CHECK(revision > 0),
  archived_document_json TEXT NOT NULL CHECK(json_valid(archived_document_json)),
  created_at TEXT NOT NULL,
  FOREIGN KEY(org_id, document_id) REFERENCES competitor_review_documents(org_id, id) ON DELETE CASCADE,
  UNIQUE(org_id, document_id, document_content_hash, taxonomy_version, issue_code, revision),
  CHECK((labeling_method = 'human' AND reviewed_by IS NOT NULL) OR (labeling_method <> 'human' AND reviewed_by IS NULL)),
  CHECK((labeling_method = 'model' AND model_id IS NOT NULL) OR (labeling_method <> 'model' AND model_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_review_issue_current
  ON review_issue_annotations(org_id, document_id, document_content_hash, taxonomy_version, issue_code, id DESC);
`;
