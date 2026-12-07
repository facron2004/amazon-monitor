export const competitorReviewSampleDateIndexSql = `CREATE INDEX IF NOT EXISTS idx_competitor_review_sample_asin_review_date
  ON amazon_competitor_review_sample(org_id, asin, review_date DESC, id DESC);`;

export const reviewVocSchemaSql = `
CREATE TABLE IF NOT EXISTS own_product_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL,
  review_date TEXT NOT NULL,
  external_review_id TEXT NOT NULL DEFAULT '',
  rating REAL NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  reviewer_name TEXT,
  variant TEXT,
  verified_purchase INTEGER NOT NULL DEFAULT 0,
  helpful_votes INTEGER,
  sentiment TEXT NOT NULL,
  topics_json TEXT NOT NULL DEFAULT '[]',
  data_source TEXT NOT NULL DEFAULT 'manual',
  last_synced_at TEXT,
  sync_status TEXT NOT NULL DEFAULT 'manual',
  sync_error TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(product_id, review_date, external_review_id, title, body),
  FOREIGN KEY (product_id) REFERENCES own_products(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_own_product_reviews_product_date ON own_product_reviews(product_id, review_date DESC);
CREATE INDEX IF NOT EXISTS idx_own_product_reviews_sentiment ON own_product_reviews(sentiment, review_date DESC);
-- Windowed VOC list queries filter by review_date and then by product_id.
CREATE INDEX IF NOT EXISTS idx_own_product_reviews_date_product ON own_product_reviews(review_date, product_id);

-- 每个产品的 Review VOC 采集状态：新鲜度跳过（减少重复访问）与逐产品封锁冷却都依赖这张表。
CREATE TABLE IF NOT EXISTS own_product_review_sync (
  product_id INTEGER PRIMARY KEY REFERENCES own_products(id) ON DELETE CASCADE,
  org_id INTEGER NOT NULL DEFAULT 1,
  last_attempt_at TEXT,
  last_success_at TEXT,
  next_due_at TEXT,
  review_count INTEGER NOT NULL DEFAULT 0,
  sync_status TEXT NOT NULL DEFAULT 'pending',
  sync_error TEXT,
  blocked_count INTEGER NOT NULL DEFAULT 0,
  blocked_until TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_own_product_review_sync_org_due ON own_product_review_sync(org_id, next_due_at);
CREATE INDEX IF NOT EXISTS idx_own_product_review_sync_org_updated ON own_product_review_sync(org_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS amazon_competitor_review_sample (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL DEFAULT 1,
  marketplace TEXT NOT NULL,
  asin TEXT NOT NULL,
  snapshot_date TEXT NOT NULL,
  review_date TEXT NOT NULL,
  external_review_id TEXT,
  rating REAL NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  reviewer_name TEXT,
  variant TEXT,
  verified_purchase INTEGER NOT NULL DEFAULT 0,
  helpful_votes INTEGER,
  data_source TEXT NOT NULL DEFAULT 'amazon_playwright',
  last_synced_at TEXT,
  sync_status TEXT NOT NULL DEFAULT 'success',
  sync_error TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_competitor_review_sample_asin_date
  ON amazon_competitor_review_sample(org_id, asin, snapshot_date);
${competitorReviewSampleDateIndexSql}
CREATE INDEX IF NOT EXISTS idx_competitor_review_sample_market
  ON amazon_competitor_review_sample(org_id, marketplace, review_date);

CREATE TABLE IF NOT EXISTS amazon_competitor_review_sync (
  org_id INTEGER NOT NULL DEFAULT 1,
  marketplace TEXT NOT NULL,
  asin TEXT NOT NULL,
  last_attempt_at TEXT,
  last_success_at TEXT,
  review_count INTEGER NOT NULL DEFAULT 0,
  sync_status TEXT NOT NULL DEFAULT 'success',
  sync_error TEXT,
  blocked_until TEXT,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (org_id, marketplace, asin)
);
`;
