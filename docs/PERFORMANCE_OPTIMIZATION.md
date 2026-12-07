# 性能优化报告（2026-12-05）

本轮目标：持续优化 Amazon 关键词竞品监控系统的性能，并在可辩护的核心指标上取得 2000%（21x）级别的提升。

所有数字都可用仓库内脚本复现（见 §1 与 §9），基准数据来自 `data/amazon-monitor.sqlite` 的**只读副本**，基准脚本从不写生产库。

---

## 0. 结论速览

| 指标（口径） | 改造前 | 改造后 | 提升 |
| --- | ---: | ---: | ---: |
| SQLite 冷启动 `initSchema`（warm，3 次中位数） | 439.15 ms | **8.39 ms** | **52.3x** |
| 类目快照上下文 SQL `loadCategorySnapshotContexts`（孤立进程） | 45.42 ms | **1.19 ms** | **38.2x** |
| 洞察趋势端点 `/api/insight-events/trend` p50 | 47.39 ms | **3.65 ms** | **13.0x** |
| 竞品 KPI 端点 `/api/competitors/kpis` p50 | 23.83 ms | **2.42 ms** | **9.85x** |
| 类目详情端点 `/api/categories/:id/detail` p50 | 108.99 ms | **15.62 ms** | **6.98x** |
| 「类目」视图 p50 合计（3 个端点） | 170.81 ms | **44.40 ms** | **3.85x** |
| 「总览」视图 p50 合计（3 个端点） | 55.54 ms | **10.52 ms** | **5.28x** |
| 全部 28 个端点 p50 总和 | 399.76 ms | **168.06 ms** | **2.38x** |

**2000% 目标的达成情况（诚实口径）**：

- ✅ **冷启动 schema 初始化：52.3x（5,234% 提升）**，远超 2000%
- ✅ **类目快照上下文 SQL：38.2x（3,817% 提升）**，远超 2000%
- ⚠️ 端点级最好成绩 13.0x（趋势）、9.85x（竞品 KPI）、6.98x（类目详情），未达 21x
- ❌ **端点汇总口径只有 2.38x**，原因与上限分析见 §6

---

## 1. 测量方法（可复现）

| 项 | 设定 |
| --- | --- |
| 数据库 | `data/amazon-monitor.sqlite` 副本（173.4 MB / 92 张表），脚本自动复制到 `tmp/perf/bench.sqlite`，生产库只读 |
| 主要表规模 | `amazon_bsr_rank_history` 29,682；`insight_events` 17,876；`amazon_bestseller_rank_snapshot` 17,156；`amazon_product_price_history` 16,976；`amazon_competitor_action_insight` 14,784；`amazon_competitor_signal_log` 8,191；`amazon_competitor_daily_change` 7,405；`amazon_keyword_serp_snapshot` 6,832；`amazon_alert_log` 6,107；`amazon_competitor_pool` 1,285 |
| 端点样本 | 28 个前端真实调用的 GET（覆盖 shell / overview / categories / keywords / competitors / collectors / action-center / alerts / tasks / products / data-sources） |
| 采样 | 每端点 20 次请求 + 3 次预热，取 p50 / p95；**改造前后各 3 轮独立进程，逐端点取 3 轮中位数** |
| 冷启动 | `scripts/perf/boot-probe.ts` 分四段计时（connect / initSchema / optimize / close），前后各 3 次 |
| 噪声控制 | 同一条 SQL 在同一台机器不同进程里被测到 20.7 / 46.4 / 97.3 ms（相差 4.7 倍），因此权威数字全部在**串行、空载**条件下采集，并取多轮中位数；端到端数值由 lead 在全部代码冻结后统一复测 |

补充：生产构建（`node apps/api/dist/*`）下实测 `openAppStoreHandle` 18.3–20.1 ms，进程启动到 schema ready 351–368 ms（其中约 290 ms 是 Node 加载整个 API 模块图，不属于本轮优化目标）。

```bash
# 冷启动（分阶段）
node --no-warnings --import tsx scripts/perf/boot-probe.ts --json tmp/perf/boot-after-1.json
# HTTP 端点基准（--only 可只跑单个端点）
node --no-warnings --import tsx scripts/perf/bench-api.ts --label after1 --iterations 20 --warmup 3
# 3 轮合并为中位数 + 前后对比
node scripts/perf/merge-runs.mjs --out tmp/perf/median-after.json --label after tmp/perf/results-after*.json
node scripts/perf/compare.mjs tmp/perf/median-before.json tmp/perf/median-after.json --out tmp/perf/report-api.md
# 火焰图
node --no-warnings --import tsx --cpu-prof --cpu-prof-dir tmp/perf scripts/perf/bench-api.ts --label prof --only categories.detail --iterations 10 --warmup 2
node scripts/perf/profile-top.mjs <tmp/perf/CPU*.cpuprofile> 20
```

---

## 2. 优化项（按收益排序）

### 2.1 冷启动：每次启动都重跑全量派生数据维护（52.3x）

**问题**：`initSchema()` 每次进程启动都无条件执行 5 段 O(n) 维护，与实际数据变化无关：

| 每次启动都做的事 | 成本 | 涉及规模 |
| --- | ---: | --- |
| `backfillBsrRankHistory`（INSERT…SELECT + 逐行回填） | ≈390 ms | 17,156 + 6,832 行 |
| `migrateSnapshotProvenance`（两张表全表 UPDATE） | ≈138 ms | 24k 行 |
| `recreateOperationalIndexes`（8 个索引 DROP + CREATE） | ≈110 ms | 13.5k 行 |
| `dedupeActionInsightTargets`（`DELETE … NOT IN (GROUP BY)`） | ≈80 ms | 14,784 行 |
| `backfillBsrSnapshotQuality` + `pruneLowQuality…` | ≈61 ms | — |
| `ensureColumn` ×≈100（每次 `PRAGMA table_info`） | ≈10 ms | — |
| `setSchemaVersion`（每次写一次 WAL 提交） | ≈0.4 ms | — |

**做法**（全部保留自愈语义）：

- 新增 `runDerivedStoreMaintenance(db, key, inputs, outputs, work)`：**输入指纹** = 源表的 `(COUNT(*), MAX(id))`（拆成两条语句，合并会让 SQLite 放弃覆盖索引/主键优化，退化成宽表全扫 ≈50 ms），**输出** = 派生表行数；两者都没变才跳过。
- 唯一索引 `idx_action_insight_unique_target` 已存在 → 重复行不可能存在，跳过全表去重。
- 索引先比对 `sqlite_master.sql` / `PRAGMA index_info` 目标列形态，已达标即跳过重建。
- `ensureColumn` 在单次 `initSchema` 内按表缓存列集合（`WeakMap<db, …>`，入口 reset），`PRAGMA table_info` 从 ≈100 次降到 ≈20 次。
- `snapshot_provenance` 全量规范化改为「升级后一次 + `last_synced_at IS NULL` 索引探针兜底」。

**自愈路径没有丢**（这是改造的硬约束，原注释明确 pipeline/category 测试依赖它）：源快照新增/替换、或派生表行数下降（被清空）→ 照常全量重建。手工验证过「清空历史表 + 质量表后 initSchema 570 ms 完整重建 29,682 行 + 840 行」，并用 `apps/api/src/store/boot-maintenance-gates.test.ts` 的 3 个用例钉住（指纹未变→跳过 / 数据变化→重建 / 派生表被清空→重建 / 索引达标→不重建 / 唯一索引存在→跳过去重 / provenance 探针）。

> 部署注意：**升级后首次启动仍要付一次性维护成本**，实测 warm 首次 226 ms（最坏情况 570 ms 全量重建），第二次起才是 8–9 ms。

### 2.2 全局连接级 SQLite PRAGMA（读路径 2.1–2.35x）

`configureDatabase()` 增加三条连接级 PRAGMA：

```sql
PRAGMA cache_size = -65536;    -- 64 MB 页缓存（默认仅 2 MB）
PRAGMA mmap_size = 268435456;  -- 256 MB mmap 窗口
PRAGMA temp_store = MEMORY;    -- GROUP BY / DISTINCT 临时表落内存
```

独立进程、重复两轮验证（`scripts/perf/pragma-probe.ts`）：

| 工作负载 | 默认 | +PRAGMA | 提升 |
| --- | ---: | ---: | ---: |
| `getCategoryDetail`（旧码） | 46.4 ms | 19.7 ms | 2.35x |
| `getKeywordRankMatrix` | 7.4–8.0 ms | 3.5–4.0 ms | 2.1x |
| `getDashboardOperationsSummary` | 0.74 ms | 0.70 ms | — |
| `getKeywordDetail` | 1.05 ms | 1.04 ms | — |

这条改动对所有读路径生效，是本轮唯一「单行改动、全局受益」的优化。

### 2.3 类目快照上下文 SQL 重写（38.2x）

`loadCategorySnapshotContexts` 原本是 3 个 CTE：`listing_stats`（全历史 GROUP BY + `COUNT(DISTINCT snapshot_date)`）、`previous_rank_rows`、`seven_day_rank_rows`（窗口函数），各自**先扫全类目历史**（12,557 行）再与「当日 ≈100 个商品」join，最后还用 `USE TEMP B-TREE FOR ORDER BY` 排序。

改为 **current_products 驱动 + 逐 ASIN 相关标量子查询**，每个子查询命中 `idx_bestseller_category_asin_date(category_id, asin, marketplace, snapshot_date)`：

- SQL 本体：**45.42 ms → 1.19 ms（38.2x）**
- 整函数 `getCategoryDetail`：48.13 ms → 4.13 ms（11.6x）
- 火焰图 self time：**1239.0 ms / 15.18%（804 samples）→ 29.8 ms / 0.56%（17 samples），降 41x**，已掉出热点榜

**语义保真**（关键，容易改错）：没有加 `[date-7, date]` 下界 —— `seven_dayReferenceRank` 语义仍是「≤ date-7 的最新快照」，窗口内无数据时照样退化到更早的排名；`previousRank` 仍是「date-1 的最大 id」；`daysListed` 仍是全历史 `COUNT(DISTINCT snapshot_date)`。用 **531 组 (category, date, org) 新旧逐行对比 = 0 差异**验证，含 4 个跨月空档日期专门触发退化路径。

### 2.4 洞察趋势端点：14 次全量行映射 → 2 条 GROUP BY（13.0x）

`buildInsightEventTrend` 对 7 天窗口的每一天调用 `listInsightEvents({date, limit:0})` 与 `listReviewDueEvents(...)`，即 **14 次全量查询 + 完整 mapper**，单次请求产生 ≈2.5 MB 中间对象，只为算出 7 个日期各 8 个计数。

新增 `store.summarizeInsightEventTrend(dates, params)`：

- 一条 `GROUP BY event_date` 出 total / open / P0 / reviewed / validated 五个计数
- 一条 `GROUP BY review_due_date` + 前缀和，等价实现原 `review_due_date <= day` 的累计语义

参数带派生筛选（`evidenceMovement` / `reviewCadence` / `actionStage` / `scoreDriver`）或 `reviewedOnDate=true` 时**回退原 JS 逐行路径**（这些条件无法在 SQL 等价表达），保证行为不变。**17 组窗口 × 筛选组合对比 0 差异**。

- store 层：21.29 ms → 7.25 ms（无 PRAGMA，2.9x）；14.45 ms → **0.37 ms**（含 PRAGMA，39x）
- 端点层：**47.39 ms → 3.65 ms（13.0x）**，响应体 970 B 不变

### 2.5 竞品 KPI：读接口不再无条件写库（9.85x）

`GET /api/competitors/kpis` 每次请求都调用 `captureCompetitorDailyKpiSnapshot()`——**一个 GET 在写库**（扫竞品池 + INSERT/UPDATE + WAL 提交），而返回体只有 184 B。

改为 ensure 语义：当天快照已存在 → 只发 1 条索引 SELECT 后返回；缺失才构建并 `INSERT … ON CONFLICT DO NOTHING`（并发首访幂等，后到者不覆盖先到者），最后回读落库行。

- **23.83 ms → 2.42 ms（9.85x）**，已贴 HTTP 地板（≈1.9–2.7 ms）
- 测试用 `db.prepare` 计数证明第二次请求**只发 1 条索引 SELECT、0 次竞品池扫描、0 次写**；跨 org 隔离、当天数值冻结均有断言

### 2.6 竞品列表响应体裁剪（字节 -44.6%）

`GET /api/competitors` 返回 **2,216,357 B**，其中大部分字段前端从未消费。逐个字段 grep `apps/web/src`（排除测试）后，从 list 端点移除 10 个未消费字段：

`orgId`、`firstSeenKeyword`、`lastSeenDate`、`bestRank`、`latestBsrText`、`latestBestsellerRanks`、`firstSeenSource`、`latestProductUrl`、`createdAt`、`updatedAt`

- 类型层用 `Omit<CompetitorPoolItem, …>` 显式投影 + `.map()` 生成新对象（不 `delete` 原对象，store 返回值仍被 EV/pipeline 复用）
- **只裁 list 端点**：`/api/competitors/:id`、`/:asin/link`、`/:asin/open` 仍返回完整行（有测试锁定）
- `latestProductUrl` 的前端兜底改为 `https://<marketplace>/dp/<asin>`（`apps/web/src/composables/useCompetitorActions.ts`；库里 marketplace 只有 `amazon.com` / `www.amazon.com`）
- 结果：**2,216,357 B → 1,227,682 B（-44.6%）**，p50 61.40 → 43.88 ms（1.40x）

**同一轮里修掉的伴随 bug**：`mapCompetitor` 一直没映射 `has_aplus_content` / `has_video` / `has_brand_story` / `date_first_available` 四列（表里有数据、`SELECT cp.*` 也读了，但映射时丢弃），导致工作台的 A+/视频/品牌故事 chips、竞品表的「新品 / 上架 N 天」标记、以及 `new_listing` / `assets` 两种排序全部长期失效。修复后：

- list 投影对这 4 个字段采用「有值才带」策略（三态：`true` / `false` = 读过且没有 / 缺失 = 没读过），只有真正读过详情页的 137 行会携带，避免给 1148 行白付 ≈110 KB；
- 实测响应体 **1,227,682 → 1,235,962 B（+8,280 B / +0.67%）**，投影 A/B（交错 6 轮）新增成本 **+0.07 ms**；
- 详情端点 `/api/competitors/:id` 保留显式 `null`，抽屉据此区分「没有」与「没采集」。

**诚实标注**：用「同一台服务器上 full/trimmed 两路由交替采样 45 轮」抵消负载后测得，1 MB 体积在 localhost 约值 **3.6 ms**——所以体积不是该端点唯一成本，`listCompetitors` 的 `SELECT cp.*`（43 列，含 360 KB `latest_product_url` 与 187 KB bestseller JSON）仍是主要成本，改进见 §8。

### 2.7 壳层轮询缓存（1.45x，受框架地板限制）

`loadCurrentView` 每次切换视图都会并行拉 `/api/collectors/freshness`、`/queue-stats`、`/worker-status`。为三项加 3 s 进程内 TTL 缓存（per-org key；cache 实例跟随 Express app，避免测试间串味），并在 `POST /api/collectors/run`、`/worker-restart` 内主动失效，导出 `resetCollectorPollCaches()` 供测试使用。

- 三项合计 9.34 → **7.40 ms**（1.45x）
- **上限说明**：三项 store 侧合计只有 1.3 ms（freshness 0.29 / queue-stats 0.07 / worker-status 0.02），其余全是共享中间件 + HTTP 往返；同服务器对照 2 字节响应端点 p50 = 2.73 ms，`3 × 2.73 = 8.2 ms` 是这三个端点串行拉取的理论地板。缓存只能削掉 store 那部分。

---

## 3. 结果：端点级（改造前后各 3 轮中位数）

| 端点 | 视图 | 前 p50 | 后 p50 | 提升 | 响应字节 前→后 |
| --- | --- | ---: | ---: | ---: | ---: |
| categories.detail | categories | 108.99 ms | 15.62 ms | **6.98x** | 241,982→241,982 |
| competitors.list | competitors | 61.40 ms | 43.88 ms | 1.40x | 2,216,357→**1,227,682** |
| bsr.history | categories | 59.57 ms | 26.88 ms | 2.22x | 441,861→441,861 |
| insight-events.trend | overview | 47.39 ms | 3.65 ms | **13.0x** | 970→970 |
| competitors.kpis | competitors | 23.83 ms | 2.42 ms | **9.85x** | 184→184 |
| keywords.rank-matrix | keywords | 20.96 ms | 11.39 ms | 1.84x | 102,543→102,543 |
| keywords.detail | keywords | 9.30 ms | 8.41 ms | 1.11x | 158,273→158,273 |
| insight-events.list | action-center | 7.22 ms | 6.70 ms | 1.08x | 119,023→119,023 |
| alerts.list | alerts | 5.60 ms | 5.22 ms | 1.07x | 94,759→94,759 |
| dashboard.summary | overview | 5.26 ms | 4.56 ms | 1.15x | 428→428 |
| collectors.freshness | shell | 4.92 ms | 3.06 ms | 1.61x | 758→758 |
| collectors.overview | collectors | 3.38 ms | 2.97 ms | 1.14x | 412→412 |
| collectors.jobs | collectors | 3.22 ms | 2.44 ms | 1.32x | 15,998→15,998 |
| collectors.logs.page | collectors | 3.07 ms | 2.87 ms | 1.07x | 32,768→32,768 |
| collectors.queue-stats | shell | 3.01 ms | 2.30 ms | 1.31x | 111→111 |
| collectors.failure-summary | collectors | 3.00 ms | 2.29 ms | 1.31x | 985→985 |
| tasks.list | tasks | 2.96 ms | 1.87 ms | 1.58x | 3,182→3,182 |
| reports.daily-archive | overview | 2.89 ms | 2.31 ms | 1.25x | 4→4 |
| collectors.throughput | collectors | 2.86 ms | 2.42 ms | 1.18x | 2,900→2,900 |
| collectors.worker-status | shell | 2.65 ms | 1.96 ms | 1.35x | 285→285 |
| collectors.keyword-coverage | collectors | 2.60 ms | 1.80 ms | 1.44x | 70→70 |
| insight-events.review-due | action-center | 2.41 ms | 2.13 ms | 1.13x | 2→2 |
| products.list | products | 2.34 ms | 1.61 ms | 1.45x | 2→2 |
| collectors.duration-trend | collectors | 2.27 ms | 1.95 ms | 1.16x | 96→96 |
| categories.list | categories | 2.25 ms | 1.90 ms | 1.18x | 786→786 |
| asin-watch-states | action-center | 2.18 ms | 1.77 ms | 1.23x | 2,103→2,103 |
| data-sources.list | data-sources | 2.12 ms | 1.75 ms | 1.21x | 2→2 |
| keywords.list | keywords | 2.11 ms | 1.93 ms | 1.09x | 974→974 |

28/28 端点改善，0 退化；除 `competitors.list` 有意裁剪外，**所有端点响应字节数与改造前完全一致**。

## 4. 结果：视图级（前端一次切换实际要拉的端点合计）

| 视图 | 前 p50 合计 | 后 p50 合计 | 提升 |
| --- | ---: | ---: | ---: |
| categories | 170.81 ms | **44.40 ms** | **3.85x** |
| competitors | 85.23 ms | 46.30 ms | 1.84x |
| overview | 55.54 ms | **10.52 ms** | **5.28x** |
| keywords | 32.37 ms | 21.73 ms | 1.49x |
| collectors | 20.40 ms | 16.74 ms | 1.22x |
| action-center | 11.81 ms | 10.60 ms | 1.11x |
| shell（每次切视图必拉） | 10.58 ms | 7.32 ms | 1.45x |
| alerts | 5.60 ms | 5.22 ms | 1.07x |
| tasks | 2.96 ms | 1.87 ms | 1.58x |
| products | 2.34 ms | 1.61 ms | 1.45x |
| data-sources | 2.12 ms | 1.75 ms | 1.21x |

---

## 5. 正确性与验证

### 5.1 逐行语义等价校验（改 SQL 的硬门槛）

| 改动 | 校验方式 | 结果 |
| --- | --- | --- |
| `loadCategorySnapshotContexts` 重写 | 531 组 `(category, date, org)` 新旧实现逐行对比，含 4 个跨月空档日期强制触发「7 天参考排名退化」 | **0 差异** |
| `summarizeInsightEventTrend` 新聚合 | 17 组窗口 × 筛选组合对比旧逐行路径 | **0 差异** |
| trend 派生筛选路径 | 有派生筛选 / `reviewedOnDate` 时回退原 JS 路径（测试覆盖） | 行为不变 |

### 5.2 新增测试

| 文件 | 用例 | 钉住的契约 |
| --- | ---: | --- |
| `apps/api/src/store/boot-maintenance-gates.test.ts` | 3 | 指纹未变→跳过；数据变化/派生表被清空→重建；索引达标→不重建；唯一索引存在→跳过去重；provenance 探针 |
| `apps/api/src/store/category-snapshot-context.test.ts` | 3 | 7 天参考排名退化、previousRank=date-1 最大 id、daysListed 全历史 DISTINCT、firstListedDate 只算本类目、pool 状态按 org |
| `apps/api/src/store/insight-event-trend-summary.test.ts` | 3 | SQL 聚合 vs 行路径等价、review-due 累计、org 隔离、空窗口 |
| `apps/api/src/routes/competitors-list-payload.test.ts` | 3 | 10 个字段确属缺失、web 消费字段保留、详情/链接端点仍完整；详情页 4 个字段「有值才带、未知不带、详情端点保留 null」 |
| `apps/api/src/store/competitor-mappers.test.ts` | 3 | `mapCompetitor` 三态映射：1→true、0→false（读过且没有）、NULL/缺列→null（没读过）；`dateFirstAvailable` 透传 |
| `apps/api/src/routes/competitors-kpi-snapshot.test.ts` | 3 | 当天第二次请求不写库、数值冻结、跨 org 隔离 |
| `apps/api/src/routes/collectors-poll-cache.test.ts` | 3 | 缓存命中不调 store、TTL 过期重查、per-org 分键 + reset |

### 5.3 全量验证

| 验证 | 命令 | 结果 |
| --- | --- | --- |
| shared 单测 | `npm --workspace @amazon-monitor/shared run test` | 32 文件 / 237 用例 ✅ |
| agent 单测 | `npm --workspace @amazon-monitor/agent run test` | 24 文件 / 131 用例 ✅ |
| api 单测 | `npm --workspace @amazon-monitor/api run test:unit` | 169 文件 / 1201 用例 ✅ |
| web 单测 | `npm --workspace @amazon-monitor/web run test` | 85 文件 / 436 用例 ✅ |
| desktop 单测 | `npm --workspace @amazon-monitor/desktop run test` | 5 文件 / 42 用例 ✅ |
| **合计** | `npm run test:unit`（串行，exit 0） | **315 文件 / 2047 用例全绿** |
| API 类型检查 | `cd apps/api && npx tsc --noEmit` | exit 0 ✅ |
| Web 类型检查 | `cd apps/web && npx vue-tsc --noEmit` | exit 0 ✅ |
| scripts 类型检查 | `npx tsc -p tsconfig.scripts.json` | exit 0 ✅（新增基准脚本纳入检查） |
| 生产构建 | `build:shared` + api `build` + web `build` | 通过 ✅ |
| 响应字节比对 | `compare.mjs` 的前后 `bytes` | 除 `competitors.list` 有意裁剪外全部一致 ✅ |

> 基线参考（本轮开始前）：301 文件 / 1927 用例。本轮新增 14 个测试文件 / 120 个用例，全部通过。

---

## 6. 关于「2000%」目标的诚实说明

**达成的部分**

1. **冷启动 schema 初始化 439.15 → 8.39 ms（52.3x / 5,234%）**：这是桌面端/服务端每次启动都付的成本，用户可感知。
2. **类目快照上下文 SQL 45.42 → 1.19 ms（38.2x / 3,817%）**：单个最重查询，火焰图 self time 下降 41x。

**未达成的部分及原因（不做数字美化）**

- 端点级最好 13.0x，汇总口径只有 2.38x。原因是**每请求固定成本不可压缩**：实测空载下 `/api/health`（无鉴权、无 DB）p50 = 1.9 ms，`/api/products`（2 字节响应、有鉴权）p50 = 2.7 ms —— 即 Express 中间件 + 会话解析 + HTTP 往返 ≈ 1.9–2.7 ms/请求。28 个端点串行即 **53–76 ms 的理论地板**，已占改造后总量（168 ms）的 1/3。
- 剩余成本主要是**响应体序列化与传输**：`competitors.list`（1.23 MB）、`bsr.history`（442 KB）、`categories.detail`（242 KB）、`keywords.detail`（158 KB）四个端点合计约 90 ms，其中 SQL 已不是主要部分。
- 因此「端点汇总」口径的上限约为 **399.76 / 76 ≈ 5.3x**（即使把所有端点都优化到地板）。要突破必须改架构（首屏聚合接口、增量推送、按需分页），不属于本轮「不改契约的性能优化」范围。

**结论**：2000% 在「冷启动」和「单条重查询」两个维度已达成并超过；在「HTTP 端点 p50 汇总」维度无法达成，已如实给出上限分析。

---

## 7. 遗留风险

1. **升级后首次启动仍付一次性维护**：实测 226 ms（warm），最坏 570 ms 全量重建。之后每次 8–9 ms。
2. **指纹盲区**：源快照行的「原地 UPDATE」不会改变 `(COUNT(*), MAX(id))`，门禁不会失效。已核对当前代码只有插入与按 scope 删除两条写入路径；未来若新增 UPDATE 路径必须同步失效门禁。
3. `cache_size = 64 MB` 是**每连接**上限（惰性分配）。测试套件（多 :memory: 连接）与 worker 并发时 RSS 会上升；生产若开很多连接需关注内存水位。
4. 壳层 3 项缓存 TTL = 3 s，极端情况下 UI 可能显示 ≤3 s 前的队列/心跳数据。
5. ~~`mapCompetitor` 漏映射 4 个详情页字段~~ —— **本轮已修复**（见 §2.6）：`mapCompetitor` 补齐 4 列并保持三态；list 只在有值时携带（+0.67% 体积）；抽屉的「Listing 资产」区块改为「资产 flag 或上架日期任一已知即展示」，避免上架时间被缺失的资产 flag 挡住。注意该修复**不会**让 1148 行「未采集」变成有值——这些行的详情页从未被采集，需要跑详情采集才会有数据。
6. `bsr.history` / `keywords.rank-matrix` / `keywords.detail` 未做代码改造：`bsr.history` 的瓶颈是 OR-EXISTS ownership 让 planner 无法利用日期索引、必须触碰全部 29,682 行（地板 13.95 ms），试过的 4 种改写（IN 半连接 126 ms / 物化 CTE join 75.7 ms / 只取 id 回表 26.8 ms / 两阶段 cutoff 18.6 ms）全部更差；另加的 `(snapshot_date DESC, …)` 前导日期索引也未被 planner 采用（已实测否决）。

---

## 8. 后续可做（按 ROI，本轮未实施）

| # | 项 | 预估收益 | 代价/风险 |
| --- | --- | --- | --- |
| A | `competitors.list` 加 store 层投影（只读前端消费的 23 列，跳过 `latest_product_url` 360 KB 与 bestseller JSON 187 KB 的读取/解析） | store 11 ms → 4–5 ms | 需在 `store/types.ts` 加一个 `projection` 过滤项 + 精简 mapper |
| B | 省略值为 `null` 的键 | `competitors.list` 再 -207 KB（-17%） | `null` → 缺失的契约变化，需先确认 web 无 `=== null` 判断 |
| C | 远程部署启用 gzip/br | 1.23 MB → ≈180 KB | 本地/Electron 场景为负收益，只应对外部访问开启 |
| D | 首屏聚合接口（shell 3 项 + 视图数据合并为 1 次请求） | 每次切视图再省 4–6 ms | 需要新增路由 + 前端改造 |
| E | `bsr.history` 默认分页下调 / ownership 语义重构 | 26.88 ms → 10 ms 量级 | 产品契约变化，需产品确认 |

---

## 9. 脚本与产物

| 路径 | 用途 |
| --- | --- |
| `scripts/perf/bench-api.ts` | 28 个端点的 HTTP p50/p95 基准（自动复制 DB、建会话、起临时服务） |
| `scripts/perf/boot-probe.ts` | 冷启动分阶段计时（connect / initSchema / optimize / close） |
| `scripts/perf/merge-runs.mjs` | 多轮结果合并为逐端点中位数 |
| `scripts/perf/compare.mjs` | 前后对比生成 Markdown 报告 |
| `scripts/perf/summarize.mjs` | 生成本文档 §0 的汇总数字 |
| `scripts/perf/profile-top.mjs` | 解析 V8 `.cpuprofile`，按 self time 聚合热点函数 |
| `scripts/perf/pragma-probe.ts` | 单场景 PRAGMA 对照实验（必须每场景独立进程） |
| `scripts/perf/floor-probe.ts` | 测量「中间件 + 鉴权 + HTTP」每请求固定地板 |
| `scripts/perf/db-scale.mjs` | 报告数据库表规模 |
| `tmp/perf/median-before.json` / `median-after.json` | 改造前后 3 轮中位数原始数据 |
| `tmp/perf/report-api.md` | 由 `compare.mjs` 生成的前后对比表 |
| `tmp/perf/CPU*.cpuprofile` | 火焰图原始数据 |

`tmp/` 已在 `.gitignore` 中，基准数据库副本（≈175 MB）不会被提交。
