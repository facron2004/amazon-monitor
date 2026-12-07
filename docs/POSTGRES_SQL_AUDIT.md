# PostgreSQL slow-SQL audit — statements that are one round trip too many, and predicates that cannot use an index

Scope: `apps/api/src/store/**` as it runs against PostgreSQL through
`apps/api/src/store/postgres-database.ts` (synchronous worker shim, **one full
round trip per statement**). SQLite behaviour is irrelevant here except as the
reason the code was written this way.

Everything below was measured, not inferred. Scratch schema `audit_slow_sql`
inside the existing local server (`postgresql://amazon_monitor:verify@127.0.0.1:55432/amazon_monitor`,
PostgreSQL 19.0, `shared_buffers=128MB`, `work_mem=4MB`, `jit=off`), generated
with `tmp/pgscan/02-seed.mjs` + `tmp/pgscan/04-reviewdocs-seed.mjs`:

| table | rows | size |
|---|---|---|
| `amazon_bestseller_rank_snapshot` | 30 000 | 44 MB |
| `amazon_bsr_rank_history` | 30 000 | 25 MB |
| `competitor_review_documents` | 20 000 | 24 MB |
| `insight_events` | 20 000 | 19 MB |
| `amazon_competitor_action_insight` | 15 000 | 12 MB |
| `amazon_product_price_history` | 15 000 | 11 MB |
| `amazon_keyword_serp_snapshot` | 8 000 | 11 MB |
| `amazon_alert_log` | 6 000 | 3.6 MB |
| `amazon_competitor_activity_event` / `_signal_log` / `_review_sample` / `own_product_reviews` | 5 000 each | — |
| `amazon_competitor_pool` | 2 000 | 2 MB |
| `amazon_collect_task_log` | 3 000 | — |
| `amazon_collect_job_queue` | 1 296 | — |
| `own_products` | 50 | — |

Marketplace values are a realistic mix (`amazon.com` ≈ 86 %, `www.amazon.com` ≈ 14 %),
because that mix is exactly what `whereMarketplace`'s `REPLACE(col,'www.','')` exists for.

Method:

1. `tmp/pgscan/10-roundtrips.mjs` patches `PostgresDatabase.prototype.prepare`
   **from the outside** (no tracked file touched), records every execution with its
   SQL text, parameters and duration, runs representative store reads, and dumps
   `tmp/pgscan/sql-dump.json`.
2. `tmp/pgscan/11-explain.mjs` replays each captured statement through
   `EXPLAIN (ANALYZE, BUFFERS)`.
3. `tmp/pgscan/14-indexes-clean.mjs` / `15-verify.mjs` measure candidate indexes
   with autovacuum disabled on the scratch tables, one `VACUUM ANALYZE` per phase,
   a discarded warm-up run, then the median of 7 runs.

## The single most important number

One statement through the shim costs **0.163–0.193 ms** even when the statement
is `SELECT 1` (300 iterations, `tmp/pgscan/10-roundtrips.mjs`); the lead measured
0.39 ms for INSERT / 0.22 ms for SELECT. Round trips, not PostgreSQL execution
time, dominate every finding below: `EXPLAIN ANALYZE` shows most per-row
statements executing in **0.03–0.06 ms**, i.e. 5–10× *less* than the round trip
that carries them. There is no prepared-statement cache in the shim —
`prepare()` re-runs the `?`→`$n` rewrite and the `AS alias` regex on every call
(measured 2.1 ms of pure `prepare()` CPU for the 251-statement products request).

---

## Ranked findings

Severity is *expected effect on a request a user waits for*, on the dataset above.

| # | Severity | Location | Pattern | Measured evidence |
|---|---|---|---|---|
| 1 | **High** | `product-store.ts:566` → `:429-440`, `:389-418`, `:376-387`; `sp-api-product-evidence.ts:44-64`, `:71-92`, `:121-134` | N+1: `listProducts` maps every row through `buildListItem`, which issues 5 statements per product | **251 statements / 6 distinct SQL** for `GET /api/products?limit=200` with 50 products; 100.7–453 ms in DB waits. Batched replacement: 4 statements, 29.4 ms vs 150 statements, 153.5 ms for 3 of the 5 queries |
| 2 | **High** | `data-coverage-store.ts:7-27` (`recordsSql`), `:60-79` | One 3-way `UNION ALL` CTE over 58 000 rows re-executed 3× (groups, totals, count) in one request | 5 statements, but the CTE runs 3×: **806.9 ms** (quiet) / 3.9 s (loaded). Every scan carries `LOWER(REPLACE(...))` projections |
| 3 | **High** | `insight-event-store.ts:224-232` (`jsonArrayContainsClause`), `:149-162` (`whereStrategyTag`), `:234-284` | `EXISTS (SELECT 1 FROM jsonb_array_elements_text(CAST(col AS jsonb)) WHERE value = ?)` — decodes the JSONB value of **every row** | `strategyTag=LOW_PRICE_RANKING`: `Index Scan … Function Scan on jsonb_array_elements_text (loops=20000)`, **Rows Removed by Filter: 20000**, **360 ms**. A GIN index alone does **not** help (502 ms, still 20 000 function loops). Rewritten as `col::jsonb @> '["PRICE_DRIVEN"]'` + GIN: **39.6 ms → 0.08 ms** |
| 4 | **Med-High** | `sql-utils.ts:134-140` (`whereMarketplace`) + 13 call sites; no functional index anywhere in `postgres-schema.sql` | `LOWER(REPLACE(col,'www.','')) = LOWER(REPLACE(?, 'www.',''))` — the column is wrapped, so no B-tree index on `marketplace` can be used | 10-day range listing `amazon_keyword_serp_snapshot`: **Seq Scan, 8 000 rows, 1 600 removed by filter, 22.45 ms** → functional index: **Index Scan, 2.10 ms (10.7×)**. Same shape on `amazon_bestseller_rank_snapshot`: 42.49 ms → **4.50 ms**. `competitor_review_documents`: **Seq Scan 20 000 rows, 13 334 removed, 7.79 ms** → 0.14 ms |
| 5 | **Medium** | `insight-event-store.ts:344-363` (`listInsightEvents` pagination) | `ORDER BY event_date DESC, CASE event_level …` + `LIMIT/OFFSET`; a CASE expression is not indexable as written | `offset=19000`: **Incremental Sort over 19 020 rows, 94.51 ms** (98.8 / 311 ms through the shim). Expression index `(org_id, event_date DESC, CASE …)` → **26.05 ms**; keyset pagination on the same index → **0.13 ms** |
| 6 | **Medium** | `competitor-store.ts:159-170` (`listCompetitors`) | Whole-pool read: no `LIMIT` in SQL, `ORDER BY is_key_competitor DESC, CASE competitor_tier …, COALESCE(...), asin` | `Seq Scan on amazon_competitor_pool` (2 000 rows) + `Sort`, **22.66 ms** (81.7 / 114.6 ms through the shim). Candidate composite index did **not** flip the plan (19.34 ms) because all rows are returned and sorted anyway — the fix is a `LIMIT`/keyset, not an index |
| 7 | **Medium** | `competitor-store.ts` `q` filter (`qWhere` pattern, same as `product-store.ts:420-427`), `review-voc-store.ts:505-530`, `ads-store.ts:227`, `inventory-store.ts:251`, `profit-store.ts:234`, `listing-health-store.ts:173` | `LOWER(col) LIKE '%' || ? || '%'` OR-chain: leading wildcard **and** wrapped column — double non-sargable | `GET /api/competitors?q=ice`: `Seq Scan on amazon_competitor_pool`, 2 000 rows, **122–188 ms**; no candidate B-tree index changes it. `GET /api/products?q=ice`: 11 statements / 10.2 ms (small table) |
| 8 | **Low-Med** | `dashboard-store.ts:11-31` (11 scalar subqueries in one `SELECT`) | Very large single statement; first execution pays planner + catalog warm-up | Cold: **229.3 ms planning / 20.7 ms execution**; second call **1.26 ms / 1.9 ms**. Total request 138–519 ms wall the first time (of which ~5–14 ms is SELECT execution) |
| 9 | **Low-Med** | `product-activity-store.ts:63-151`; `dashboard-store.ts:14-30`; `sp-api-product-evidence.ts:56,86-87,113-114` | `(CAST(? AS TEXT) IS NULL OR col = ?)` "optional filter" guard; and 8 separate statements per activity-calendar request | The guard keeps the OR in the plan, so `org_id`/`marketplace` cannot drive an index. Today: each activity query 0.05–0.14 ms because `asin` indexes carry them; dashboard subqueries 0.02–0.09 ms. **Negligible now, latent as tables grow**; activity calendar = **9 round trips, 96.7–137.9 ms** total for 9 × ~0.1 ms of SQL |
| 10 | **Low** | `keyword-snapshot-store.ts:247-253` (rank matrix / snapshot list) | 3-date `IN (...)` scan of the SERP table joined to monitors, `ORDER BY` not covered | `Bitmap Index Scan on idx_keyword_serp_date`, 3 200 rows, sort on top: 18.14 ms → 13.66 ms with `(snapshot_date, keyword_id, absolute_rank)` → marginal; 4 statements, 170–308 ms shim wall |

### Negligible / "checked and fine" — do not spend time here

- **`GET /api/dashboard/events-feed`** — 1 statement, 5.6 ms, `Index Scan using idx_insight_events_org_date`. Fine.
- **`GET /api/dashboard/today-actions`** (`listTopInsights`) — 1 statement, `Index Scan using idx_insight_events_level`, 0.17 ms of SQL. Fine.
- **`GET /api/alerts`** — 1 statement, `Index Scan`-eligible ordering on `(org_id, created_at DESC, id DESC)`, 4.2 ms. Fine.
- **`GET /api/category-signals`** — 1 statement, 7.4 ms. Fine.
- **`GET /api/keywords`** — 1 statement, 1.8 ms. Fine.
- **`GET /api/categories/:id/detail`** — 10 statements, 91–163 ms total, every statement ≤ 2.8 ms of SQL (best statement: `Index Only Scan using idx_bestseller_review_history`). Bounded, no N+1 — only the 10 round trips are avoidable.
- **`GET /api/categories/:id/diff`** — 5 statements / 3 distinct SQL, 22.7 ms. Fine.
- **`GET /api/keywords/:id/detail`** — 5 statements, 44.7 ms, all index-backed (0.02–0.07 ms each). Fine.
- **`whereMarketplace` where `asin` drives the query** (`product-activity-store.ts`): measured `Index Scan using idx_bestseller_asin_date_rank`, `idx_signal_asin_date`, `idx_bsr_history_asin`, `idx_product_price_history_promo_lookup`, 0.05–0.14 ms each. The wrapped predicate is a *residual filter* here, not a plan blocker. No action.
- **`COUNT(DISTINCT …)`** — `data-coverage-store.ts:29,36` (inside the CTE above, already counted), `keyword-snapshot-store.ts:306` (`COUNT(DISTINCT keyword)` over ≤ 40 monitors), `category-snapshot-context.ts:54`, `competitor-store.ts:350`, `operational-store.ts:197`. All bounded by their driving key; no wide-table `COUNT(DISTINCT)` over an ungrouped table. No action.
- **`NOT IN (SELECT …)`** — only in `migration-utils.ts:63/78` and `action-insight-migrations.ts:28`, i.e. offline one-shot migrations. No action on request latency.
- **`TRIM(col) = ''` / `NULLIF(TRIM(col), '')`** — only in `migration-utils.ts:281-349` (offline migration) and `review-embedding-store.ts:143/158`, `data-coverage-store.ts:40-45` (projection / small tables). No action.
- **`ON CONFLICT` targets** — spot-checked every target that carries data: `amazon_product_master UNIQUE(asin, marketplace)` (`category-snapshot-store.ts:219`), `own_product_daily_metrics UNIQUE(product_id, metric_date)` (`product-store.ts:578`), `amazon_competitor_pool UNIQUE(org_id, asin, marketplace)` (`competitor-store.ts:60,421`), `insight_events` PK (`insight-event-store.ts:128`), `amazon_bsr_rank_history` / `amazon_competitor_action_insight` / `amazon_competitor_daily_kpi_snapshot` — all present in `postgres-schema.sql`. `queue-store.ts:180,247` uses targetless `ON CONFLICT DO NOTHING`, which cannot miss an index. No action.
- **Per-row statements already fixed by the lead** (`review-document-store.ts` import batching, `review-embedding-store.ts` chunk publish, shared migration helpers): confirmed remaining loop statements are bounded — `review-issue-store.ts:29` (per label, ≤ 20), `collection-freshness-store.ts:136` (3 task types), `sp-api-fact-store.ts:142` (deduped set). No action.

---

## Findings in detail

### F1 — `listProducts` is a 251-statement request (N+1)

`apps/api/src/store/product-store.ts:566`

```ts
const rows = db.prepare(`SELECT * FROM own_products ${sql} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`)
  .all(...params, limit, offset);
return rows.map((row) => buildListItem(db, mapProduct(row), filter.date));   // ← per row
```

`buildListItem` (`:429-440`) per product issues:

| statement | source | measured EXPLAIN |
|---|---|---|
| `SELECT * FROM own_product_daily_metrics WHERE product_id = ? … LIMIT ?` | `:389-406` | 0.05 ms |
| `SELECT … FROM sp_api_sales_traffic_daily WHERE product_id = ? …` | `sp-api-product-evidence.ts:79-90` | 0.05 ms |
| `SELECT … FROM data_source_override_audits …` | `product-metric-effective-store.ts:169-174` (only when a manual+SP-API date overlaps) | — |
| `SELECT … FROM sp_api_sales_traffic_daily … LIMIT 1` | `sp-api-product-evidence.ts:49-59` | 0.03 ms |
| `SELECT … FROM sp_api_inventory_latest WHERE product_id = ? …` | `sp-api-product-evidence.ts:125-132` | 0.03 ms |
| `SELECT event_level, COUNT(*) … FROM insight_events WHERE asin = ? …` | `:376-387` | 0.14 ms (`Index Scan using idx_insight_events_asin`) |

Measured with 50 products (`tmp/pgscan/roundtrips-summary.txt`):

```
GET /api/products?limit=200 (N+1)   251 stmt   6 sql   273.7ms  (second run under load: 494.9ms)
```

251 statements × ~0.19 ms round trip = **~48 ms of pure transport**, plus JSON
serialisation of 6 result sets per product. `limit` defaults to 200
(`product-store.ts:561`), so a real org with 200 products pays ~1 000 statements.

Same defect in `getProductDetail` (`:536-550`): 6 statements for one product,
acceptable, but it shares `metricRows`/`eventPressure` with the list path.

**Fix (set-based):** one statement per concern for the whole page, then join in
memory:

```ts
// 1) page of products (already exists)
// 2) one statement for all metrics of the page
SELECT * FROM own_product_daily_metrics
 WHERE product_id IN (SELECT value::bigint FROM jsonb_array_elements_text(CAST(? AS jsonb)))
 ORDER BY product_id, metric_date DESC;
// 3) one statement for SP-API sales rows of the page (same IN list)
// 4) one statement for sp_api_inventory_latest (same IN list, status='success')
// 5) one statement for event pressure, grouped by asin
SELECT asin, event_level, COUNT(*) AS count, MAX(score_total) AS max_score
  FROM insight_events
 WHERE asin IN (SELECT value FROM jsonb_array_elements_text(CAST(? AS jsonb)))
   AND event_date <= ? AND event_date >= ?
 GROUP BY asin, event_level;
```

`jsonArraySql(db, "?")` in `sql-utils.ts:81-84` already produces exactly this
expression for PostgreSQL, and `resolveEffectiveProductMetricsForProducts`
(`product-metric-effective-store.ts:69-109`) already implements the multi-product
shape — the list path simply does not use it.

Measured replacement (`tmp/pgscan/17-batch-and-plan.mjs`, same shim, same DB,
50 products, statements 2–4):

```
batched (4 statements, ids=50):            29.4 ms/request
per-product serial (3 × 50 statements):   153.5 ms/request
```

→ **5.2× faster for three of the five per-product queries**, and the remaining
two collapse into the same pattern. Expected end-to-end gain on the 251-statement
request: ~274 ms → ~40–50 ms.

### F2 — `getDataCoverageSnapshot` runs its 58 000-row CTE three times

`apps/api/src/store/data-coverage-store.ts:7-27` builds `recordsSql`: a
`UNION ALL` over `amazon_keyword_serp_snapshot ⋈ amazon_keyword_monitor`
(8 000), `amazon_bestseller_rank_snapshot ⋈ amazon_bestseller_category_monitor`
(30 000) and `competitor_review_documents` (20 000), each projecting
`LOWER(REPLACE(marketplace,'www.',''))`, `CAST(x IS NOT NULL AS integer)` flags
and a `dedupKey`. `:69-80` then executes the same CTE **three times** — once for
the page of groups, once for the totals, once for `COUNT(*)`:

```ts
const groups   = db.prepare(`${cte} SELECT * FROM groups … LIMIT ? OFFSET ?`).all(...)
const totals   = db.prepare(`${cte} SELECT dataset, SUM(…) … FROM groups GROUP BY dataset`).all(...)
const totalGroups = db.prepare(`${cte} SELECT COUNT(*) AS totalGroups FROM groups`).get(...)
```

Measured: `GET /api/data-coverage` = **5 statements, 806.9 ms** (quiet machine)
and **3 915 ms** when the server was loaded. Also note `:64,67` use
`substr(start_time, 1, 10)` / `substr(q.created_at, 1, 10)` as range predicates
on TEXT timestamps — that substring is non-sargable, so the collections/jobs
aggregates always scan their tables.

**Fix:** materialise once per request (`WITH records AS MATERIALIZED (…)`,
already supported on PG 12+) and derive the three results from one execution, or
compute totals and `COUNT(*)` in the same pass:

```sql
WITH records AS MATERIALIZED ( … ),
     scoped  AS (SELECT *, CAST(businessDate BETWEEN ? AND ? AS integer) AS inWindow FROM records),
     groups  AS ( … GROUP BY … )
SELECT 'page' AS part, … FROM groups ORDER BY … LIMIT ? OFFSET ?
UNION ALL
SELECT 'totals', … FROM (SELECT dataset, SUM(…) FROM groups GROUP BY dataset) t;
-- totalGroups: use window function COUNT(*) OVER () on the page instead of a third scan
```

And replace `substr(col,1,10) BETWEEN ? AND ?` with `col >= ? AND col < ?` on the
raw TEXT ISO timestamps (they are ISO-8601 `YYYY-MM-DD HH24:MI:SS`, so plain
string comparison is both correct and sargable).

### F3 — jsonb array predicates decode every row and cannot use GIN as written

`apps/api/src/store/insight-event-store.ts:224-232`

```ts
const array = path ? `(${…} -> '${path.slice(2)}')` : column;
return `EXISTS (SELECT 1 FROM ${jsonArraySql(db, array)} WHERE value = ?)`;
// → EXISTS (SELECT 1 FROM jsonb_array_elements_text(CAST(attribution_tags_json AS jsonb)) WHERE value = ?)
```

`whereStrategyTag` (`:149-162`) ANDs/ORs several of these together
(`:234-284`), plus `jsonNumberSql` predicates such as
`CAST(NULLIF(evidence_json::jsonb ->> 'currentRank','') AS double precision) BETWEEN 1 AND 100`.

Measured `GET /api/insight-events?strategyTag=LOW_PRICE_RANKING`:

```
BEFORE 360.30 ms :: Index Scan using idx_insight_events_org_date
                 + Function Scan on jsonb_array_elements_text (loops=20000)
                 :: Rows Removed by Filter: 20000+3
WITH GIN 502.76 ms :: same plan, GIN index never used
REWRITE  39.56 ms → 0.08 ms :: Bitmap Index Scan on gin((attribution_tags_json::jsonb) jsonb_path_ops)
```

The GIN index is only usable after the predicate is expressed as containment.
The rewrite for the common case (`attributionTag`, and the leading clause of each
`strategyTag` branch) is mechanical:

```sql
-- instead of  EXISTS (SELECT 1 FROM jsonb_array_elements_text(col::jsonb) WHERE value = $1)
attribution_tags_json::jsonb @> to_jsonb($1::text)
```

`jsonNumberSql` predicates on `evidence_json` remain per-row, but once the
containment clause is index-driven the candidate set collapses from 20 000 rows
to a handful, and the numeric filters become free. Cost estimate: 360 ms → < 1 ms
for a selective tag; even a tag present on 50 % of rows drops to a bounded scan.

### F4 — `whereMarketplace` cannot use any index; the schema has no functional index

`apps/api/src/store/sql-utils.ts:134-140`

```ts
export function whereMarketplace(column: string, value: unknown): WhereBuilder | null {
  if (value === undefined || value === null) return null;
  return { clause: `LOWER(REPLACE(${column}, 'www.', '')) = LOWER(REPLACE(?, 'www.', ''))`, param: value as StoreValue };
}
```

Call sites: `category-snapshot-store.ts:104`, `keyword-snapshot-store.ts:237`,
`product-activity-store.ts:32,38,44,50,57`, `data-coverage-store.ts:51,63,66`,
`review-document-store.ts:26`, `sql-utils.ts:158` (`buildCalendarFilterClauses`).

`apps/api/src/store/postgres-schema.sql` contains **zero** occurrences of `lower(`
— there is no functional index for this predicate, and the four boot-time indexes
in `schema/category-schema.ts`, `schema/queue-schema.ts`,
`schema/review-voc-schema.ts` do not cover it either.

Measured (median of 7, `tmp/pgscan/index-report.txt`):

```
Q1 listSnapshots 10-day range + whereMarketplace   (amazon_keyword_serp_snapshot, 8k)
  BEFORE 22.45 ms :: Seq Scan on amazon_keyword_serp_snapshot s · rows removed by filter 1600
  AFTER   2.10 ms :: Index Scan using pgscan_i2_serp_market_norm                     (10.7×)

Q2 listCategorySnapshots 10-day range + whereMarketplace (amazon_bestseller_rank_snapshot, 30k)
  BEFORE 42.49 ms :: Bitmap Heap Scan on amazon_bestseller_rank_snapshot (10 000 rows) + Sort
  AFTER   4.50 ms :: Index Scan Backward using pgscan_i1_bestseller_market_norm      (9.4×)

Q3 listReviewDocuments org + marketplace + source_type (competitor_review_documents, 20k)
  BEFORE  7.79 ms :: Seq Scan, rows removed by filter 13334
  AFTER   0.14 ms :: Index Scan using pgscan_i3_review_docs_scope                    (55×)
```

Honest caveat: where `asin` or `category_id` is present (`product-activity-store`,
category detail), PostgreSQL still uses the asin/category index and treats the
wrapped predicate as a residual filter — 0.05–0.14 ms, **no action needed there**.
The damage is confined to marketplace-scoped list/report endpoints.

Recommended fix, in order of preference:

1. **Normalise on write.** Every writer already has the value in hand; store the
   canonical form (`amazon.com`) and keep `whereMarketplace` as an equality on
   the raw column (`whereEq`) — then the existing `(…, marketplace, …)` indexes
   work and no functional index is needed. `review-document-store.ts:81` already
   does `normalizeAmazonMarketplaceHost(...).replace(/^www\./, "")` before insert;
   `category-snapshot-store.ts:74-95` and `keyword-snapshot-store.ts` do not.
2. If historical rows must keep the `www.` prefix, add the functional indexes in
   the next section and keep `whereMarketplace` unchanged.

### F5 — deep `OFFSET` on the insight feed

`apps/api/src/store/insight-event-store.ts:344-363` builds
`ORDER BY event_date DESC, CASE event_level WHEN 'P0' THEN 3 WHEN 'P1' THEN 2 ELSE 1 END DESC, score_total DESC, updated_at DESC, id ASC`
plus `LIMIT/OFFSET`. The CASE ordering defeats the plain
`(org_id, event_date)` index, so `OFFSET 19000` sorts 19 020 rows:

```
BEFORE 94.51 ms :: Incremental Sort over 19 020 rows (Index Scan Backward using idx_insight_events_org_date)
AFTER  26.05 ms :: Index Scan using pgscan_i5_insight_feed   (expression index, sort eliminated)
KEYSSET 0.13 ms :: same index, WHERE (event_date, CASE…, score_total, updated_at, id) < (…) LIMIT 20
```

Fix: keyset pagination for the feed (`after`/`before` cursor over the composite
key) and keep the expression index for the ordered first page. Deep `OFFSET`
should stay supported only for compatibility and can be capped.

### F6 — `listCompetitors` reads and sorts the entire pool

`apps/api/src/store/competitor-store.ts:163-170` has no `LIMIT` at all; the route
`GET /api/competitors` therefore returns every competitor row and sorts in
PostgreSQL:

```
Seq Scan on amazon_competitor_pool cp (2 000 rows) + Sort on
  is_key_competitor DESC, CASE competitor_tier …, COALESCE(latest_category_rank, latest_bsr_rank, latest_rank, 999999), asin
22.66 ms median · 81.7–122 ms through the shim
```

A matching composite index (`pgscan_i7_competitor_order`) did **not** change the
plan (19.34 ms, still Seq Scan + Sort) because all rows are returned anyway —
PostgreSQL is right. The cost is linear in pool size, so the endpoint degrades as
the pool grows. Fix: `LIMIT ? OFFSET ?` (or keyset on the same expression
composite), and for the "just the key competitors" panel a partial index
`… WHERE status = 1`.

### F7 — free-text search is a full scan by construction

`LOWER(col) LIKE '%' || ? || '%'` OR-chains: `product-store.ts:420-427`,
`competitor-store.ts` (`qWhere`), `review-voc-store.ts:505-530`,
`ads-store.ts:227`, `commerce-store-store.ts:97`, `data-source-store.ts:427`,
`inventory-store.ts:251`, `listing-health-store.ts:173`, `profit-store.ts:234`,
`promotion-store.ts:147`.

Double non-sargability (function on the column *and* a leading wildcard) means no
B-tree index can help; measured `GET /api/competitors?q=ice` = `Seq Scan on
amazon_competitor_pool`, **122–188 ms** for 2 000 rows, growing linearly.

Fix (not measured here, flagged for a follow-up): `CREATE EXTENSION pg_trgm` +
`CREATE INDEX … USING gin (lower(coalesce(brand,'')) gin_trgm_ops)` on the 2–3
columns that matter per endpoint, or route the long-text one
(`review-voc-store.ts:526`, `review-document-store.ts` search) through the already
existing `to_tsvector` GIN index (`idx_review_documents_search`) instead of LIKE.
Adding a trgm index requires a superuser/extension decision, so it is not in the
index list below.

### F8 — first request to `/api/dashboard/summary` pays 229 ms of planning

`apps/api/src/store/dashboard-store.ts:11-31` puts 11 scalar subqueries in one
`SELECT`; `dashboard-operations.ts:69-126` adds another 4-way-UNION statement.

```
cold: Planning Time 229.34 ms · Execution Time 20.74 ms
warm: Planning Time   1.26 ms · Execution Time  1.89 ms
```

Every request is a fresh unnamed statement (no statement cache in the shim), so
the 229 ms is paid on the first hit after boot/plan-cache churn and 1.3 ms after.
Measured end-to-end: 138.5 ms (quiet) → 519.5 ms (loaded) for 4 statements, while
`EXPLAIN ANALYZE` shows only 5–14 ms of execution. Fix if it matters: split the
11 subqueries into 2–3 smaller statements (cheap, 3 round trips) or memoise the
handful of counts for a few seconds — but the current shape is not a correctness
or scaling risk.

### F9 — `(CAST(? AS TEXT) IS NULL OR col = ?)` optional-filter guards

`dashboard-store.ts:14-30`, `product-activity-store.ts:66-144`
(`AND (CAST(? AS TEXT) IS NULL OR EXISTS (SELECT 1 FROM … m WHERE m.id = … AND m.org_id = ?))`),
`sp-api-product-evidence.ts:56,86-87,113-114`,
`competitor-store.ts:379` (`getCompetitor`), `keyword-snapshot-store.ts:307`.

PostgreSQL keeps the `OR` in the plan, so `org_id`/`marketplace` cannot drive an
index, and inside `product-activity-store` the guard wraps an `EXISTS` on a
*joined* table on every row. At today's sizes this costs nothing measurable
(0.02–0.14 ms per statement, indexes on `asin`/`id` carry the query), so this is a
**latent** issue, not a current one. Fix pattern when a table gets big: build the
SQL for the two cases instead of one SQL with a runtime `IS NULL` switch.

### F10 — verification commands (reproduce everything above)

```powershell
# 0) live server must already be running; do not restart it
$env:PGSCAN_SCHEMA = "audit_slow_sql"
$env:DATABASE_URL  = "postgresql://amazon_monitor:verify@127.0.0.1:55432/amazon_monitor"
cd tmp/pgscan

node 01-init-schema.mjs              # create schema + apply postgres-schema.sql + the 4 boot indexes
node 02a-identity.mjs                # org 1 / user 1 (ensureDefaultIdentity rows)
node 02-seed.mjs                     # 30k bestseller / 30k bsr history / 20k insight_events / 15k … (≈30 s)
node 04-reviewdocs-seed.mjs          # +20k competitor_review_documents

node --no-warnings 10-roundtrips.mjs          # statement counts per representative request → roundtrips-summary.txt, sql-dump.json
node --no-warnings 11-explain.mjs             # EXPLAIN (ANALYZE, BUFFERS) replay → explain-dump.json
node --no-warnings 14-indexes-clean.mjs       # before/after candidate indexes
node --no-warnings 15-verify.mjs              # per-query before/after plan heads → index-report.txt
node --no-warnings 17-batch-and-plan.mjs      # batched vs per-row read cost + planner time
```

`10-roundtrips.mjs` imports the **built** `apps/api/dist/store/*` modules and wraps
`PostgresDatabase.prototype.prepare` in memory; no tracked source file is edited.
Run `npm run build --workspace apps/api` first if `dist` is stale.

---

## Recommended indexes

All five were created and measured on the scratch schema; creation cost on these
row counts is 20–460 ms per index (measured), so on production volumes use
`CREATE INDEX CONCURRENTLY`. They are additive — no query rewrite required.

```sql
-- 1) marketplace predicates that today wrap the column (whereMarketplace)
CREATE INDEX CONCURRENTLY idx_bestseller_market_norm
  ON amazon_bestseller_rank_snapshot (lower(replace(marketplace, 'www.', '')), snapshot_date, category_id, rank_no);

CREATE INDEX CONCURRENTLY idx_serp_market_norm
  ON amazon_keyword_serp_snapshot (lower(replace(marketplace, 'www.', '')), snapshot_date DESC, keyword_id, absolute_rank);

CREATE INDEX CONCURRENTLY idx_review_docs_scope
  ON competitor_review_documents (org_id, lower(replace(marketplace, 'www.', '')), source_type, reviewed_at DESC, id DESC);

-- 2) insight feed: ordered page without a sort, and deep OFFSET support
CREATE INDEX CONCURRENTLY idx_insight_feed_order
  ON insight_events (org_id, event_date DESC,
                     (CASE event_level WHEN 'P0' THEN 3 WHEN 'P1' THEN 2 ELSE 1 END) DESC,
                     score_total DESC, updated_at DESC, id);

-- 3) insight event jsonb tag filters (only useful together with the @> rewrite in F3)
CREATE INDEX CONCURRENTLY idx_insight_tags_gin
  ON insight_events USING gin ((attribution_tags_json::jsonb) jsonb_path_ops);

-- 4) competitor pool ordered access (pairs with the LIMIT fix in F6)
CREATE INDEX CONCURRENTLY idx_competitor_order
  ON amazon_competitor_pool (org_id, is_key_competitor DESC,
                             (CASE competitor_tier WHEN 'core' THEN 1 WHEN 'rising' THEN 2 WHEN 'activity' THEN 3 ELSE 4 END),
                             (COALESCE(latest_category_rank, latest_bsr_rank, latest_rank, 999999)), asin);
```

Measured before/after (`tmp/pgscan/index-report.txt`, median of 7 runs after one
warm-up, autovacuum disabled on the scratch tables, `VACUUM ANALYZE` between phases):

| query | before | after | plan change |
|---|---|---|---|
| `listSnapshots` 10-day range + `whereMarketplace` (`amazon_keyword_serp_snapshot`) | **22.45 ms** | **2.10 ms** | `Seq Scan` (1 600 rows removed by filter) → `Index Scan` |
| `listCategorySnapshots` 10-day range + `whereMarketplace` (`amazon_bestseller_rank_snapshot`) | **42.49 ms** | **4.50 ms** | `Bitmap Heap Scan` of 10 000 rows + `Sort` → `Index Scan Backward` |
| `listReviewDocuments` org + marketplace + source_type | **7.79 ms** | **0.14 ms** | `Seq Scan` (13 334 rows removed) → `Index Scan` |
| feed page `OFFSET 19000` | **94.51 ms** | **26.05 ms** | `Incremental Sort` over 19 020 rows → index-ordered scan |
| feed page, keyset instead of OFFSET (no index change to the query text) | 1.12 ms | **0.13 ms** | index-ordered, no sort |
| `strategyTag` jsonb filter | **360.30 ms** | 502.76 ms *(GIN unused)* → **0.08 ms** after the `@>` rewrite | `Function Scan … loops=20000` → `Bitmap Index Scan` |
| `listCompetitors` whole pool | 22.66 ms | 19.34 ms *(no plan change — needs `LIMIT`)* | `Seq Scan` + `Sort` in both |

Index 4 (`idx_competitor_order`) is only worth adding **together with** the
`LIMIT` fix; on its own the planner correctly ignores it.

---

## Summary

| pattern | verdict |
|---|---|
| Per-row store calls in read paths (`listProducts`, `product-activity-store` ×8, `getDataCoverageSnapshot` ×3) | **real, dominant cost** — 251 statements / ~274 ms for one products page; batched reads measured 5.2× faster |
| `LOWER(REPLACE(col,'www.',''))` marketplace predicate | **real** — Seq Scan on every marketplace-scoped list/report; 9–55× faster with a functional index, or free if writers normalise the value |
| `jsonb_array_elements*` in WHERE | **real** — 20 000 per-row JSON decodes, 360 ms; GIN alone is useless, `@>` rewrite takes it to 0.08 ms |
| CASE-expression `ORDER BY` + deep `OFFSET` | **real** — 94.5 ms → 26 ms (index) → 0.13 ms (keyset) |
| No `LIMIT` on a whole-table list (`listCompetitors`) | **real but bounded** — 22.7 ms now, linear growth |
| Leading-wildcard `LIKE` OR-chains | **real** — needs pg_trgm/FTS, not a B-tree index |
| First-request planning of the 11-subquery dashboard statement | minor (229 ms once, 1.3 ms warm) |
| `(CAST(? AS TEXT) IS NULL OR col = ?)` guards | latent only — nothing measurable today |
| `COUNT(DISTINCT …)`, `NOT IN (SELECT …)`, `TRIM(...)`, `ON CONFLICT` targets | fine as written — see the no-action list |

---

## Implementation status (2026-12-05)

What from this audit has already been changed in the code, so the next reader does
not redo it. See [POSTGRES_SQL_MIGRATION.md](POSTGRES_SQL_MIGRATION.md) for the
dialect-completeness side of the same round.

| finding | status |
|---|---|
| **F3** `jsonb_array_elements*` in WHERE | **Fixed.** `jsonArrayContainsClause()` in `store/insight-event-store.ts` now emits `CAST(col AS jsonb) @> CAST(? AS jsonb)` on PostgreSQL (SQLite keeps `json_each`), with `jsonArrayContainsParam()` encoding the tag as a one-element JSON array. Verified against the real schema: the planner picks `idx_insight_tags_gin` (`Index Cond: ((attribution_tags_json)::jsonb @> '["PRICE_DRIVEN"]'::jsonb)`), 8.3 ms cold / 1.6 ms warm on 20k events. |
| **Indexes 1–3** (`idx_bestseller_market_norm`, `idx_serp_market_norm`, `idx_review_docs_market_norm`) | **Added** as `store/schema/postgres-indexes.ts`, applied at boot by `openServiceStore()` (`CREATE INDEX IF NOT EXISTS`, one savepoint per index so a bad row degrades to a warning instead of blocking startup). |
| **Index 2** (`idx_insight_feed_order`) | **Added** (same module). |
| **Index 3** (`idx_insight_tags_gin`) plus the `evidence_json -> 'strategyTags'` twin | **Added** (same module). |
| **Index 4** (`idx_competitor_order`) | **Deferred** — the audit measured no plan change without a `LIMIT` on `listCompetitors`, and adding a `LIMIT` changes API semantics. |
| **F5** deep `OFFSET` → keyset | **Deferred** — needs a pagination contract change (`before=<cursor>`); the ordering index that removes the sort is in place. |
| **F6** `listCompetitors` without `LIMIT` | **Deferred** — same reason as above. |
| **F7** `LOWER(col) LIKE '%…%'` OR-chains | **Deferred** — needs `pg_trgm` (`CREATE EXTENSION`) or a full-text column; both are deployment decisions. |
| **F1** `listProducts` 251 statements | **Deferred** — the largest remaining win (274 ms → ~50 ms) but it means restructuring `product-store` read composition; tracked here for the next round. |
| **F2** data-coverage 3× repeated CTE | **Deferred** — same category (one request, three aggregate passes). |
| **F8** dashboard first-call planning (229 ms) | **Deferred** — one-off per connection; warm is 1.3 ms. |
| **F9/F10** statement-count and 3-date SERP scan | **Not actionable** at current row counts. |
| Round-trip N+1 write paths (not in the ranked list) | **Fixed** in this round: batched `importReviewDocuments`, batched `publishReviewEmbeddingIndex` (see the migration document for measurements). |

