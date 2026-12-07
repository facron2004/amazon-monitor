# Code Review — Store 层（apps/api/src/store/**、apps/api/src/agent-os/**）

- 审查人：review-store（task-4）
- 日期：2026-12-05
- 范围：`apps/api/src/store/**`（约 150 个文件，含 schema 片段与迁移）、`apps/api/src/agent-os/**`
- 环境事实（审查期间 AGENTS.md 被并行进程更新）：**PostgreSQL 16+ 为服务端主库，node:sqlite 仅桌面版（已停止维护）**。因此「PostgreSQL 可达路径」优先于 SQLite 专属路径。
- 约束遵守：未 revert/stash/commit；未触碰 `data/amazon-monitor.sqlite`；只改 `store/**` 与新增测试；未改路由/web/scripts/docs 其它章节。

## 结论摘要

| 级别 | 数量 | 已修 | 只报 |
|---|---|---|---|
| P0 | 0 | – | – |
| P1 | 1 | 1 | 0 |
| P2 | 6 | 2 | 4 |
| P3 | 8 | 0 | 8 |

Store 层整体质量高于预期：未发现越权读写、数据丢失、事务跨 `await`、无 LIMIT 的对外接口等 P0 问题；83 处 `withTransaction`、`clampLimit/clampOffset` 覆盖率高，迁移普遍有幂等门禁。本轮修掉的是「跨两条写入路径的 NULL 语义不一致」这个真实数据缺陷、一批 `NOT IN` 的 NULL 不安全/不可 anti-join 写法，以及 review-security 指出的「存储层缺一道 Amazon URL 白名单」。

---

## P1

### P1-1 关键词采集 upsert 会丢弃 `best_rank`，竞品池「历史最佳排名」对手动添加/遗留行永久为空 — 已修

- 位置：`apps/api/src/store/competitor-store.ts` → `keywordCompetitorConflictSql`（原 417–420 行）
- 问题：原表达式为
  ```sql
  best_rank = CASE
    WHEN amazon_competitor_pool.best_rank IS NULL OR excluded.best_rank IS NULL THEN NULL
    WHEN amazon_competitor_pool.best_rank < excluded.best_rank THEN amazon_competitor_pool.best_rank
    ELSE excluded.best_rank END,
  ```
  `best_rank` 的语义是「历次观测到的最小排名」。当库里的行 `best_rank IS NULL` 时（手动添加的竞品 `createManualCompetitor` 明确写 `best_rank = NULL`；历史/迁移遗留行也可能为 NULL），第一次被关键词采集命中时本应写入新观测到的排名，结果却被写成 `NULL` —— 永远补不上。
  同一张表由类目采集写入的那份 upsert（`category-snapshot-store.ts`）用的是正确的三分支写法（任一侧为 NULL 时保留非空侧），两条写入路径语义不一致，可证明是 bug 而不是设计。
- 用户影响：手动添加（或历史遗留）后又被关键词采集命中的竞品，「最佳排名」长期为空；`services/competitor-history-service.ts:156` 的 `bestKeywordRank` 走 `competitor.bestRank`，在无日历数据时会回退到这个字段，前端 `CompetitorActivityCalendarPanel` 显示 `-`。类目采集路径会把它修正，所以表现为「同样的动作，走类目能填上、走关键词填不上」。
- 修复：改为与类目路径一致的三分支 CASE（任一侧 NULL 时保留非空侧，否则取 min）。仅影响原本写 NULL 的分支，其它分支行为不变。
- 回归测试：`apps/api/src/store/competitor-store.test.ts` 新增 `fills best_rank for pool rows that predate the first keyword sighting`（3 步：手动行 bestRank 为 null → 关键词首见后应为 7 → 更差的名次不得覆盖历史最佳）。**先写测试见红**（`"bestRank": null` vs `7`），改完转绿；该文件 3/3 通过。
- 取舍：没有扩大范围去修「`best_rank` 是否该由 category 路径覆盖 keyword 路径」等其它语义差异（见 P3-5）。

---

## P2

### P2-1 `id NOT IN (SELECT …)` → `NOT EXISTS`（NULL 不安全 + 无法 anti-join） — 已修

- 位置（PG 可达路径，`StoreDatabase` 签名）：
  - `apps/api/src/store/runtime-pruner.ts:44`（队列终态行按 task_type 保留最近 500）
  - `apps/api/src/store/runtime-pruner.ts:63`（终态行总量超 5000 时的全局裁剪）
  - `apps/api/src/store/runtime-pruner.ts:78`（任务日志只保留最近 2000 条）
  - `apps/api/src/store/action-insight-migrations.ts:28`（行动洞察全表去重）
- 问题：`NOT IN (子查询)` 在子查询列可空时因三值逻辑会**静默变成「一行都不删」**（修剪器因此永久不修剪）；即使列非空，两个引擎也规划不成 anti-join，PostgreSQL 上退化成 hashed subplan。本仓库这几处取的都是 `id`（NOT NULL 主键），NULL 陷阱实际不可达，但风险形态与闸门口径都要求改写。
- 修复：改成等价的 `NOT EXISTS (SELECT 1 FROM (…) keep WHERE keep.<pk> = <table>.id)`；`runtime-pruner` 里 3 条 + 去重 1 条。SQLite 与 PostgreSQL 双引擎语法均安全（无 `PRAGMA`/`rowid` 等专有语法）。
- 验证：`runtime-pruner.test.ts` / `retention-prune.test.ts` / `keyword-dedupe-migrations.test.ts` / `review-issue-store.test.ts` 共 16 用例绿；`npm run verify:db:postgres-sql` 的 `NOT IN` 告警 4 条消失（warnings 57 → 53）。
- 未改：`keyword-dedupe-migrations.ts:11/37`、`schema/queue-schema.ts:38` 是同形态写法，但它们拿 `DatabaseSync`（SQLite 专属、闸门归类 sqlite-confined，PG 上根本走不到），改动无收益且属于他人并行修改区外的低价值 diff，故留报告。

### P2-2 `deleteKeyword` 的竞品池清理分支是死代码 — 只报不改（需要决策）

- 位置：`apps/api/src/store/monitor-store.ts:103-117`
- 问题：`withTransaction` 内先 `DELETE FROM amazon_keyword_serp_snapshot WHERE keyword_id = ?`，再执行
  ```sql
  DELETE FROM amazon_competitor_pool
  WHERE org_id = ? AND (first_seen_keyword = ? OR EXISTS (
      SELECT 1 FROM amazon_keyword_serp_snapshot s
      WHERE s.asin = amazon_competitor_pool.asin AND s.marketplace = amazon_competitor_pool.marketplace
        AND s.keyword_id = ?))
  ```
  `EXISTS` 依赖的正是上一条语句刚删掉的快照行，**该分支恒为假**（无测试覆盖）。
- 影响：删除关键词后，只经由该关键词发现的竞品仍留在竞品池里（池列表/计数的残留数据）。
- 为什么不直接改：把池清理挪到快照删除之前（按原意让 EXISTS 生效）会连带删掉「该竞品同时还在其它关键词里被跟踪」的行，取决于产品语义；也可能反过来应该加 `NOT EXISTS(other keywords)` 才算完整。两种改法用户可见行为不同，需要 lead/产品决策。建议下一轮定语义后补测试再改。

### P2-3 每次启动都 `DROP INDEX` + 重建 + 全表去重队列索引 — 只报不改

- 位置：`apps/api/src/store/db.ts:145`（`DROP INDEX IF EXISTS idx_queue_dedup_active`）+ `schema/queue-schema.ts:37-43`（去重 DELETE + `CREATE UNIQUE INDEX`）
- 问题：`initSchema` 每次都会先删掉队列的 HTTP 活跃唯一索引，再跑一次全表去重 DELETE 后重建。这个「重建」只在索引形态变更时才需要；现在等于每次进程启动都给队列表付一次全表扫描 + 索引重建（队列表是运行时热点，`getCollectionFreshness`/`getQueueStats` 都读它）。
- 建议：照 `operational-scope-migrations.ts` 已有的做法，用 `PRAGMA index_info` / `pg_indexes` 比对现有索引形态（列顺序 + 部分索引谓词）后再决定是否重建。属于「启动性能」，不是正确性问题，故不单方面改。

### P2-4 无 orgId 的调用入口用默认值 `orgId = 1`（多租户静默串租户风险）— 只报不改

- 位置（示例）：`competitor-store.ts:203` `upsertCompetitorsFromSnapshots(items, orgId = 1)`、`operational-store.ts:48/99` `insertDailyChanges/insertAlerts(items, orgId = 1)`、`operational-store.ts:160` `insertTaskLog(input.orgId ?? 1)`、`insight-event-store.ts:731` `listAsinWatchStates(orgId = 1)`、`queue-store.ts:160` `pushJob(..., orgId = 1)`。
- 问题：`(CAST(? AS TEXT) IS NULL OR org_id = ?)` 这套「不传 orgId 就跨全库」的写法（全仓 60 处）是**有意的单租户模式**；但写入型入口的默认值 1 更危险：多租户部署下调用方漏传 orgId 不会报错，而是**把数据写进组织 1**。
- 结论：这是设计取舍，不是我能单方面改的契约（改成必填会破坏所有 pipeline/worker 调用点，属其它小组范围）。建议下一轮把「写路径 orgId 必填」作为一个独立议题。

### P2-5 循环内 `prepare` 的 PG 往返热点 — 只报不改（评估后认为收益 < 风险）
- 位置（闸门 ROUND-TRIP 段）：`review-issue-store.ts:29`（每个 label 最多 5 条语句）、`collection-freshness-store.ts:136`（3 个 task_type × 2 条，上限 6 次往返）、`category-price-store.ts:199`、`product-metric-effective-store.ts:164`、`review-document-store.ts:107`、`review-embedding-store.ts:175`、`sp-api-fact-store.ts:142`。
- 评估：
  - `review-issue-store.saveReviewIssueAnnotations` 的循环语义是串行的（每条 label 要先查上一版本、再取 `MAX(revision)+1`、再按优先级决定是否跳过），批量改写会改变语义；单次标注 5–15 个 label ≈ 25–75 次往返（PG 上约 10–30ms），属于用户主动动作而非热循环 → 不改。
  - `collection-freshness-store` 只有 3 个 task_type，往返上限 6 次 → 不改。
  - `sp-api-fact-store.ts:142` 是 `insertRowsInBatches` 内部按批次缓存 prepare 的写法，属预期批量，不是逐行。
  - 其余几处是单次 `prepare` 出现在循环外层（闸门启发式），无逐行执行。
- 结论：无「N 行 → N 次往返」的真热点需要在本轮修；闸门该项在我复跑时已报 0（脚本由并行进程维护，非我改动所致）。

### P2-6 存储层缺 Amazon URL 白名单（review-security 发现，已按新写入路径补齐） — 已修

- 位置：`apps/api/src/store/validation.ts:25-43`（`validateCategoryInput`）、`apps/api/src/store/competitor-store.ts` `upsertManual`
- 问题：`validateCategoryInput` 只校验 `new URL()` 能否解析，不校验 host。`categoryUrl = "http://169.254.169.254/latest/meta-data"`、`https://amazon.com.evil.example/…` 都能通过 Store 层校验入库，而 `categoryUrl` 就是采集器的导航目标。采集侧 sink（`buildBestSellerPageUrl` → `assertAmazonNavigationUrl`）已被 security 组补齐，**实际不可利用**，但存储层没有第二道防线：绕过路由的写入路径（agent tool、数据导入、恢复备份、手改行）仍可把任意 origin 落库。
  同形态问题：手动竞品的 `latest_product_url` 是用 `https://${marketplace}/dp/${asin}` 拼出来的，`marketplace` 未校验，等于允许把任意 host 写进竞品池（前端「打开 Amazon」直接消费它）。
- 修复：
  - `validateCategoryInput` 追加 `assertAmazonNavigationUrl(input.categoryUrl, "categoryUrl")`（导航侧口径：Amazon-owned host，比严格白名单宽松，**历史数据里的 `amazon.in` / `m.amazon.com` 仍可编辑**，不会被「改一次就报错」卡住；`http(s)` 以外的 scheme 一并拒绝）。这覆盖 `createCategoryMonitor` 与 `updateCategoryMonitor` 两条写入路径。
  - `upsertManual` 在建 URL 之前校验 `isAmazonOwnedHost(marketplace) || isAllowedAmazonMarketplace(marketplace)`（同时兼容 `www.amazon.de`、`m.amazon.com`、国家站与 `US`/`DE` 这类市场代码），否则 400。
- 覆盖面（明确说明）：**Store 层所有「用户可传 URL/host」的入参已覆盖**——`categoryUrl`（类目监控 create/update）、`marketplace`（手动竞品）。未覆盖且不打算在本轮改的：`SerpSnapshot.productUrl`（来自解析器而非用户输入，且导航 sink 已拦）、`data_source_configs`（表里没有 base URL 列，无 URL 入参）、通知渠道 `target`（飞书 webhook 不是 Amazon 域名，白名单口径不同，属 notifications/security 域）。
- 回归测试：新增 `apps/api/src/store/validation.test.ts`（3 用例：拒绝云元数据/任意域/`amazon.com.evil.example`/非 http(s)；继续接受 `www.amazon.com|de`、`m.amazon.com`、`amazon.in`；非 URL 输入保留旧错误文案），并在 `competitor-store.test.ts` 增加「非 Amazon marketplace 被拒 + 4 个合法 Amazon host 通过」的用例。全部先红后绿。

---

## P3（只报不改）

1. **`clampLimit(0)` 语义不统一**：`insight-event-store.ts:349/579/680` 把 `limit = 0` 当「不限」（内部聚合用），`product-store.ts:401`、`category-snapshot-store.ts:110` 等把 `0` 当「返回空」。外部输入已被 `routes/insight-events.ts:65` 的 zod `min(1)` 挡住，故不构成越权，但 store 契约应当写进 `types.ts` 注释或统一。
2. **`resetQueue()` 无 org 过滤且无调用方**：`queue-store.ts:423` 直接 `DELETE FROM amazon_collect_job_queue`（跨租户），目前全仓无调用点（`types.ts:824` 只剩类型声明）——死代码 + 潜在越权面，建议删除。
3. **`db.ts` `initSchema` 里 ~40 行 `ensureColumn` 重复调用两遍**（94–144 与 157–205 基本重复）。第二遍靠 `ensureColumn` 的列缓存才变廉价；维护上容易漏改其中一份。
4. **`mapCompetitor` 的兜底 URL 硬编码美国站**：`competitor-mappers.ts:149` `row.latest_product_url ?? \`https://www.amazon.com/dp/${row.asin}\`` —— `amazon.de` / `amazon.co.jp` 的竞品会得到错误站点链接（当前池列表已改为走 `/link` 接口，所以影响面小）。
5. **`competitor_tier` 两条路径的合并策略不一致**：关键词 upsert 只保留 `core`（`competitor-store.ts` 中 `CASE WHEN pool.competitor_tier='core' THEN 'core' ELSE excluded...`），类目 upsert 对 core/rising/activity 三级都做 OR 合并。同一 ASIN 的 tier 会随最后一条写入路径抖动。
6. **`withTransaction(db, work: () => void)` 允许传 `async` 回调**：TS 里 `() => Promise<void>` 可赋给 `() => void`，异步回调会让事务跨 `await` 边界（SAVEPOINT 失效）。当前全仓 `withTransaction(db, async …)` 命中 **0** 处，但类型上加一层 `work: () => void` 的 `ReturnType extends void` 守卫能防未来回归。
7. **`insertRowsInBatches` 的 PG 分支在 `conflict.key` 返回 `null` 时允许同批重复键**：`sql-utils.ts:53-59` 对 `key === null` 跳过去重，PostgreSQL 会抛 `ON CONFLICT DO UPDATE command cannot affect row a second time`。当前只有 `action-insight-migrations.ts:305-311`（brand-ASIN 场景）会返回 null。
8. **小项**：`review-voc-store.ts:70-86` 的 `productReviewConflict` 用 `excluded.reviewer_name/variant/helpful_votes` 直接覆盖（再次采集解析不到时会擦掉历史值）；`product-store.listProducts` 每行再做 3 次子查询（`buildListItem` → `metricRows` + `getSpApiProductEvidence` + `eventPressure`），200 行 = 600 次往返，PG 上是该接口的主成本。

---

## 必查清单逐条结论

1. **租户隔离**：`(CAST(? AS TEXT) IS NULL OR org_id = ?)`（60 处）是显式设计的「未传 orgId = 单租户全库」；逐个核对后**没有发现 orgId 有值时仍跨库读写的查询**。真正的风险在写路径默认值 `orgId = 1`（P2-4）。`createScheduledDataSourceSyncRuns` / `markDataSourcesPending` 是我重点核对的两个新入口：前者用 `data_source_configs` 的 `org_id` 校验并把不匹配当 404，后者只按主键更新（契约上收 org 内 id，见 P2-4）。
2. **事务边界**：`withTransaction` 83 处；**事务回调里 `await` 命中 0**；多写方法无事务的只有 3 个 grep 假阳性（`updateInsightEventStatus`/`failJob` 是 if-else 单写分支）。嵌套依赖 SAVEPOINT 正确（`sql-utils.ts:17-31`）。唯一裸事务是 `queue-store.ts:273` `BEGIN IMMEDIATE`（SQLite 分支，PG 已 fork；若未来在事务内调用会报错，属 P3）。
3. **分页与上限**：所有对外 list/search 都走 `clampLimit`/`clampOffset`；`LIMIT -1` 已全部换成 `LIMIT 9223372036854775807`（PG 不接受负 LIMIT）；`limit: 0` 语义不统一见 P3-1；`listCompetitors` / `listDailyChanges` / `listKeywords` 无 LIMIT，但类型契约与路由注释都声明是「全量列表」（竞品池过滤/排序在前端，见 `routes/competitors.ts:40-44`），不是遗漏。
4. **幂等与竞态**：`pushJob`/`pushJobs`（PG 侧 `pg_advisory_xact_lock` + 部分唯一索引）、`createScheduledDataSourceSyncRuns`（幂等键 + 冲突后重查）、`claimReviewDueEvents`（事务内 claim 表 + `ON CONFLICT DO NOTHING`）、`createAgentRunOnce`（幂等键 + 指纹校验 + 409）、`captureCompetitorDailyKpiSnapshot`（首访冻结 + `DO NOTHING` + 重读）、`sp-api` 的 `promoteFacts`（`DO NOTHING` + 差额 `DO UPDATE`，created/updated 计数自洽）。`failJob` 是先读后写但带 lease 守卫，单 worker 语义下安全。
5. **错误处理**：写失败没有「catch 后当成功返回」；`runtime-pruner`/`db-backup` 的 catch 都在维护任务里且会 log。`withTransaction` 内抛错一律 rollback 后重抛。
6. **映射与类型**：本轮唯一实质缺陷是 `best_rank`（P1-1）。其余 mapper 未发现 0 当假值、漏 `?? null`、数字/字符串混用；三态布尔统一走 `flagToInt`/`flagFromInt`；业务日期（`YYYY-MM-DD`）与 ISO 时间戳的边界用法一致（`isoDateOffset`/`offsetStoreDate` 都用 UTC）。
7. **schema/迁移/索引**：用项目闸门代替手工 `EXPLAIN`——`npm run verify:db:postgres-sql` 结果 **errors 0**（PG 可达路径无 SQLite 专有语法）、**warnings 53**（全部是非 sargable 谓词：`operational-store.ts` 13、`migration-utils.ts` 8、`category-insight-store.ts` 4、`category-price-store.ts` 4、`dashboard-operations.ts` 4…，属热查询优化候选，不是正确性问题）。我逐条核对了 `migration-utils.ts:258` 那 8 条 `LOWER(...) LIKE`：**LIKE 的模式串已全小写且列被 `LOWER()` 包裹，SQLite/PG 结果等价，闸门的「LIKE 大小写折叠」提示在该处是误报**。迁移幂等性：`runStoreMigrationOnce` + `runDerivedStoreMaintenance` 指纹门禁（源表 COUNT/MAX(id) + 派生表行数）设计正确；唯一「每次启动都重跑」的重活是队列索引重建（P2-3）。`runDerivedStoreMaintenance` 的探针 `last_synced_at IS NULL` 依赖「写入路径都会写该列」这一前提，已由两条快照写入路径保证。
   `npm run verify:db:postgres-schema` 需要 `DATABASE_URL`/`--url`，本环境无 PG 实例 → **未验证**（已知限制，建议 CI 里跑）。
8. **死代码/重复**：`resetQueue`（P3-2）、`db.ts` 的 ensureColumn 重复块（P3-3）、`listBsrRankHistoryRows` 仅经 `migrations.ts` 再导出而全仓无业务调用（与 `listUsableBsrRankHistoryRows` 重复度高）。注释与实现不符：`monitor-store.ts:100-102` 的注释解释的是 `withTransaction` 选型而非竞品清理逻辑（P2-2 就藏在这段）。

---

## 验证结果

```
# 类型检查
cd apps/api && npx tsc --noEmit            → exit 0（无输出，改完全部修复后复跑）

# 全量 API 单测（npm --workspace @amazon-monitor/api run test:unit，最终结果）
Test Files  173 passed (173)
Tests       1257 passed (1257)
  （基线 170 文件 / 1205 用例；本轮新增 3 个测试文件/用例组：competitor-store 2 个、
    validation 3 个，其余增量为工作树里其它小组/上一轮已在上游的用例）
  过程中曾出现一次 1 failed：src/services/agent-runtime-deadline.test.ts:98
  （expect(vi.getTimerCount()).toBe(0) → 1）——单独重跑 8/8 绿，全量复跑亦绿，
  判定为并行负载下的计时器抖动（服务层，非 store 层、非本次改动）。

# 改动相关定向用例
npx vitest run src/store/competitor-store.test.ts src/store/validation.test.ts → 7/7 passed
npx vitest run src/store/{runtime-pruner,retention-prune,keyword-dedupe-migrations,review-issue-store}.test.ts
                                                                        → 16/16 passed
npx vitest run src/store                                               → 39 files / 180 tests passed

# PostgreSQL SQL 闸门（脚本由并行进程维护，未修改）
npm run verify:db:postgres-sql
  改前：errors 0 / warnings 57（含 NOT IN 4 条）
  改后：errors 0 / warnings 53（NOT IN 0 条），ROUND-TRIP 段 0
npm run verify:db:postgres-schema  → 需要 DATABASE_URL，本环境无 PG 实例，无法执行（未验证）
```

## 修复清单

| 文件 | 改动 | 测试 |
|---|---|---|
| `apps/api/src/store/competitor-store.ts` | ①`keywordCompetitorConflictSql.best_rank` 三分支 NULL 语义（P1-1）②`upsertManual` 校验 marketplace 为 Amazon host（P2-6） | `store/competitor-store.test.ts` 新增 2 用例 |
| `apps/api/src/store/validation.ts` | `validateCategoryInput` 追加 `assertAmazonNavigationUrl`（P2-6） | 新增 `store/validation.test.ts`（3 用例） |
| `apps/api/src/store/runtime-pruner.ts` | 3 处 `id NOT IN (SELECT …)` → `NOT EXISTS`（P2-1） | `store/runtime-pruner.test.ts`、`store/retention-prune.test.ts` |
| `apps/api/src/store/action-insight-migrations.ts` | `dedupeActionInsightTargets` 同上（P2-1） | 由 `keyword-dedupe-migrations.test.ts` / `review-issue-store.test.ts` 与全量套件覆盖 |

公开函数签名一处未改（无新增/删除参数，无行为变更式重构）。两处「新写入路径校验」只在非法输入上抛 400，合法输入行为与错误文案保持兼容。

## 建议下一轮追的风险

1. **写路径 orgId 默认值 1（P2-4）**：多租户下漏传即静默写错组织，且没有任何一条测试会红。建议把「写路径 orgId 必填」作为独立议题，配合 EV/pipeline/worker 三个调用面一起改。
2. **`deleteKeyword` 的竞品池清理语义（P2-2）**：现在是死分支 + 残留数据，改法取决于产品对「竞品池 = 历史全集还是当前全集」的定义。
3. **PostgreSQL 迁移后的序号/返回语义**：`postgres-database.ts` 的 `run()` 靠「表有 bigint id 且 SQL 无 RETURNING 时自动追加 `RETURNING id`」来模拟 `lastInsertRowid`，一旦某条 INSERT 走 `ON CONFLICT DO NOTHING` 且调用方直接 `Number(lastInsertRowid)` 就会拿到 0（后续 `SELECT ... WHERE id = 0` 抛错）。当前调用点都先判 `changes`，但这是最容易在 PG 迁移里踩到的坑，建议补一条闸门或统一封装。
4. **`verify:db:postgres-schema` 未纳入本次验证**（无 PG 实例）：桌面库迁移/新增列缺列会在写入时失败，属高风险但本环境不可验证。
5. **仍然「无校验」的出站 URL 面**：通知渠道 `target`（飞书 webhook，`store/validation.ts:validateNotificationInput` 只判非空）+ `SerpSnapshot.productUrl`（解析器产物）。前者是真正的出站请求目标（SSRF 面），建议和 security 组定一个 feishu 域名白名单后落在 `validateNotificationInput`；后者已被导航 sink 覆盖，可不动。
