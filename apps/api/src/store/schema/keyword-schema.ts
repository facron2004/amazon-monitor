export const keywordSchemaSql = `
CREATE TABLE IF NOT EXISTS amazon_keyword_serp_snapshot (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword_id INTEGER NOT NULL,
  keyword TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  snapshot_date TEXT NOT NULL,
  page_no INTEGER,
  position_in_page INTEGER,
  absolute_rank INTEGER,
  organic_rank INTEGER,
  sponsored_rank INTEGER,
  asin TEXT,
  title TEXT,
  brand TEXT,
  image_url TEXT,
  product_url TEXT,
  current_price REAL,
  original_price REAL,
  coupon_text TEXT,
  coupon_value REAL,
  coupon_rate REAL,
  final_estimated_price REAL,
  currency TEXT,
  rating REAL,
  review_count INTEGER,
  ice_type TEXT,
  is_sponsored INTEGER DEFAULT 0,
  is_prime INTEGER DEFAULT 0,
  deal_badge TEXT,
  delivery_text TEXT,
  bsr_rank INTEGER,
  bsr_category TEXT,
  bsr_text TEXT,
  bestseller_ranks_json TEXT,
  detail_collected_at TEXT,
  card_badge TEXT,
  bought_in_past_month INTEGER,
  seller_text TEXT,
  availability_text TEXT,
  rating_distribution_json TEXT,
  has_aplus_content INTEGER,
  has_video INTEGER,
  has_brand_story INTEGER,
  date_first_available TEXT,
  data_source TEXT NOT NULL DEFAULT 'manual',
  last_synced_at TEXT,
  sync_status TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_keyword_date ON amazon_keyword_serp_snapshot(keyword_id, snapshot_date);
CREATE INDEX IF NOT EXISTS idx_asin_date ON amazon_keyword_serp_snapshot(asin, snapshot_date);
CREATE INDEX IF NOT EXISTS idx_keyword_price_low_lookup ON amazon_keyword_serp_snapshot(asin, current_price, keyword_id)
  WHERE current_price IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_keyword_activity_calendar ON amazon_keyword_serp_snapshot(asin, marketplace, snapshot_date, absolute_rank);
CREATE INDEX IF NOT EXISTS idx_keyword_competitor_lookup ON amazon_keyword_serp_snapshot(asin, marketplace, keyword_id, keyword);
CREATE INDEX IF NOT EXISTS idx_keyword_rank ON amazon_keyword_serp_snapshot(keyword_id, absolute_rank);
CREATE INDEX IF NOT EXISTS idx_keyword_promo_lookup ON amazon_keyword_serp_snapshot(asin, marketplace, snapshot_date, absolute_rank);
CREATE INDEX IF NOT EXISTS idx_keyword_link_lookup ON amazon_keyword_serp_snapshot(asin, keyword_id, snapshot_date DESC, absolute_rank);
CREATE INDEX IF NOT EXISTS idx_keyword_serp_date ON amazon_keyword_serp_snapshot(snapshot_date);
CREATE INDEX IF NOT EXISTS idx_keyword_serp_synced_at ON amazon_keyword_serp_snapshot(last_synced_at);
CREATE INDEX IF NOT EXISTS idx_keyword_serp_created_at ON amazon_keyword_serp_snapshot(created_at);

CREATE TABLE IF NOT EXISTS amazon_keyword_serp_summary (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword_id INTEGER NOT NULL,
  keyword TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  snapshot_date TEXT NOT NULL,
  page_no INTEGER NOT NULL,
  result_start INTEGER,
  result_end INTEGER,
  result_total INTEGER,
  results_per_page INTEGER,
  result_text TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(keyword_id, snapshot_date, page_no)
);
CREATE INDEX IF NOT EXISTS idx_keyword_summary_keyword_date ON amazon_keyword_serp_summary(keyword_id, snapshot_date);
CREATE INDEX IF NOT EXISTS idx_keyword_summary_date ON amazon_keyword_serp_summary(snapshot_date);

CREATE TABLE IF NOT EXISTS amazon_competitor_pool (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL DEFAULT 1 REFERENCES organizations(id),
  asin TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  title TEXT,
  brand TEXT,
  image_url TEXT,
  first_seen_keyword TEXT,
  first_seen_date TEXT,
  last_seen_date TEXT,
  appear_keyword_count INTEGER DEFAULT 0,
  best_rank INTEGER,
  latest_rank INTEGER,
  lowest_price REAL,
  latest_price REAL,
  latest_review_count INTEGER,
  latest_product_url TEXT,
  coupon_text TEXT,
  deal_badge TEXT,
  latest_bsr_rank INTEGER,
  latest_bsr_category TEXT,
  latest_bsr_text TEXT,
  latest_bestseller_ranks_json TEXT,
  card_badge TEXT,
  bought_in_past_month INTEGER,
  seller_text TEXT,
  availability_text TEXT,
  rating_distribution_json TEXT,
  has_aplus_content INTEGER,
  has_video INTEGER,
  has_brand_story INTEGER,
  date_first_available TEXT,
  source_type TEXT DEFAULT 'keyword',
  first_seen_source TEXT,
  latest_category_name TEXT,
  latest_category_rank INTEGER,
  ice_type TEXT,
  competitor_tier TEXT DEFAULT 'watch',
  competitor_reasons_json TEXT,
  is_key_competitor INTEGER DEFAULT 0,
  status INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(org_id, asin, marketplace)
);
CREATE INDEX IF NOT EXISTS idx_competitor_pool_source_tier ON amazon_competitor_pool(org_id, source_type, competitor_tier, latest_category_rank);
CREATE INDEX IF NOT EXISTS idx_competitor_pool_rank ON amazon_competitor_pool(org_id, status, is_key_competitor, latest_category_rank, latest_bsr_rank, latest_rank);

CREATE TABLE IF NOT EXISTS amazon_competitor_daily_kpi_snapshot (
  org_id INTEGER NOT NULL REFERENCES organizations(id),
  snapshot_date TEXT NOT NULL,
  total_count INTEGER NOT NULL,
  core_count INTEGER NOT NULL,
  new_count INTEGER NOT NULL,
  price_active_count INTEGER NOT NULL,
  key_count INTEGER NOT NULL,
  captured_at TEXT NOT NULL,
  PRIMARY KEY (org_id, snapshot_date)
);
CREATE INDEX IF NOT EXISTS idx_competitor_daily_kpi_date ON amazon_competitor_daily_kpi_snapshot(snapshot_date, org_id);
`;
