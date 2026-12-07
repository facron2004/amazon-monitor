# Store 域 P2 批次 A —— 推进报告

- 执行人：p2-store（task-8）
- 日期：2026-12-05
- 范围：`apps/api/src/store/**` + 新增测试；报告 `docs/code-review/store-p2.md`
- 背景：`docs/CODE_REVIEW_2026-12-05.md` §3、`docs/code-review/store.md`、`AGENTS.md`「双引擎 Store / 禁止逐行 SQL」
- 约束遵守：未 revert / checkout / stash / commit；未触碰 `data/amazon-monitor.sqlite`；未改 routes / web / shared / scripts / AGENTS.md / package.json；SQL 全参数化；零 `any`；公开签名除 A5 的 `resetQueue` 删除外**未变**，返回结构未变。

## 结论摘要

| 项 | 状态 | 一句话 |
|---|---|---|
| A1 `lastInsertRowid` × `ON CONFLICT DO NOTHING` | **已修（含引擎对齐）** | 40 处逐一审计（37 个使用点 + 3 处非使用点）：**当前没有**「被吞掉的插入 + 信任该 id」的危险组合（危险的是**结构**不是现状）；2 处脆弱的写法改成 `DO NOTHING ... RETURNING *`；SQLite 侧被吞掉的插入统一返回 `lastInsertRowid = 0`，与 PG shim 语义对齐，杜绝「陈旧 rowid 指向另一行」 |
| A2 `listProducts` 每行 3 次子查询 | **已修** | 逐行查询换成整页批量；**整页固定 6 条语句，与页大小无关**（旧：1 + 每行 5–6） |
| A3 `mapCompetitor` URL 硬编码美国站 | **已修** | 按行内 `marketplace` 构造；`amazon.com` / `www.amazon.com` / `US` 行输出逐字节不变 |
| A4 `clampLimit(0)` 语义 | **契约已写明 + 修 1 处真矛盾** | 三种落地（不限制 / 沿用默认 / 空页）逐个核对；`bsr-store.listBsrRankChanges` 的 offset 被丢弃 + 负数变空页已修，其余仅补注释与测试 |
| A5 `ensureColumn` 重复 + `resetQueue` 死代码 | **已修（含 1 处破契约）** | 删除 42 行重复 `ensureColumn`（行为不变）；`resetQueue` 全仓零调用 → 从 `types.ts` 接口与实现一起删除 |
| A6 队列唯一索引每次启动 DROP+去重+CREATE | **已修** | 先比索引形态（列顺序 + 部分索引谓词），达标跳过；只在形态不符时重建。**仅影响 SQLite 启动路径**，PG 不受影响 |

---

## A1 —— `lastInsertRowid` 与 `ON CONFLICT DO NOTHING` 的 PG 语义

### A1.1 根因

`PostgresDatabase.prepare()` 对「有 bigint 自增 id 且 SQL 不含 RETURNING」的 INSERT 追加
`RETURNING id`，`run()` 用返回行的 `id` 模拟 `lastInsertRowid`：

```ts
// apps/api/src/store/postgres-database.ts:57-67
const write = hasGeneratedId && !/\bRETURNING\b/i.test(query)
  ? query.trimEnd().replace(/;$/, "") + " RETURNING id"
  : query;
run: (...) => {
  const { rows, changes } = this.query(write, values);
  const id = rows[0]?.id;
  return { changes, lastInsertRowid: typeof id === "number" ? id : 0 };
}
```

于是两个引擎在「`ON CONFLICT DO NOTHING` 真的冲突」时都不等于「刚插入/已存在那一行的 id」，但**表现不同**：

| 引擎 | 冲突被吞掉时 `changes` | 冲突被吞掉时 `lastInsertRowid` | 危险度 |
|---|---|---|---|
| PostgreSQL（同步 shim） | 0 | **0**（无 RETURNING 行） | 可控：0 不是合法 id，读出来会 `WHERE id = 0` 查不到 → 显式失败 |
| SQLite（裸 `node:sqlite`） | 0 | **连接上一条语句的陈旧 rowid（指向完全无关的行）** | 高：读出来的 id **能查到一行**，但那是错的行 |

实测（node 24.14 / `node:sqlite`）：

```
raw 1st      : { changes: 1, lastInsertRowid: 1 }
raw unrelated: { changes: 1, lastInsertRowid: 2 }
raw swallowed: { changes: 0, lastInsertRowid: 2 }   ← 陈旧 rowid 指向 beta 行，不是 alpha
```

### A1.2 审计表

「40 处」的构成：**37 个真实使用点** + 1 处局部类型注解（`data-source-store.ts:195` 的
`let result: { lastInsertRowid: number | bigint }`，不是使用）+ 1 个生产者
（`postgres-database.ts:66` 的 shim）+ 1 个接口声明（`store-database.ts:7`）。

**表 A —— 37 个使用点**。「语句可静默不写」只取决于语句自身有没有
`ON CONFLICT … DO NOTHING`（没有该子句的普通 INSERT，撞唯一约束会**抛错**，两引擎都抛，
不会交出错误的 id）。

| # | 位置 | INSERT 形态 | 可静默不写？ | 唯一约束 | 现在怎么用 id | 危险 |
|---|---|---|---|---|---|---|
| 1 | `agent-store.ts:40` createAgentSession | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 2 | `agent-store.ts:64` appendAgentMessage | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 3 | **`agent-store.ts:131` createAgentRunOnce** | **`ON CONFLICT(...) DO NOTHING`** | **是** | `(org,user,session,idempotency_key)` | 原 `changes===1` 才读 id → **已改 `RETURNING *`** | **已修** |
| 4 | `agent-store.ts:217` appendAgentRunEvent | `INSERT … SELECT COALESCE(MAX(sequence),0)+1` | 否 | 无唯一索引 | 按 id 回读 | 否 |
| 5 | `agent-store.ts:244` createAgentStep | 同上 | 否 | 无 | 按 id 回读 | 否 |
| 6 | `agent-store.ts:272` createAgentToolCall | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 7 | `agent-store.ts:310` createActionProposal | 普通 INSERT（先按幂等键查） | 否（并发会抛） | — | 按 id 回读 | 否 |
| 8 | `agent-store.ts:373` modifyActionProposal(replacement) | 普通 INSERT | 否 | — | 存入 `replacementId` 回读 | 否 |
| 9 | `agent-store.ts:384` modifyActionProposal(approval) | 普通 INSERT | 否 | — | 存入 `approvalId` 回读 | 否 |
| 10 | `agent-store.ts:407` recordActionApproval | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 11 | `agent-store.ts:431` decideActionProposal(approval) | 普通 INSERT | 否 | — | 存入 `approvalId` 回读 | 否 |
| 12 | `agent-store.ts:481` beginActionExecution | 普通 INSERT（事务内 + 状态守卫） | 否 | — | 存入 `executionId` 回读 | 否 |
| 13 | `ai-run-store.ts:60` createAiRun | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 14 | `commerce-store-store.ts:46` | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 15 | `data-source-override-store.ts:83` | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 16 | `data-source-store.ts:115` createDataSource | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 17 | `data-source-store.ts:205` createDataSourceSyncRun | 普通 INSERT + `catch(唯一冲突)` → 自然键回读 | 否（抛后被 catch） | `(data_source_id, idempotency_key)` 部分唯一 | catch 分支**不读 id** | 否（残留风险见 §R2） |
| 18 | `identity-mappers.ts:91` insertOrganization | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 19 | `monitor-store.ts:47` createKeyword | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 20 | `monitor-store.ts:157` createCategoryMonitor | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 21 | `notification-store.ts:47` createNotificationSchedule | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 22 | `notification-store.ts:127` insertNotificationSendLog | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 23 | `operational-store.ts:185` insertTaskLog | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 24 | `product-store.ts:472` createProduct | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 25 | `promotion-store.ts:78` | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 26 | `review-issue-store.ts:60` saveReviewIssueAnnotations | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 27 | `task-store.ts:241` addTaskNote | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 28 | `workflow-mappers.ts:195` insertTask | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 29 | `workflow-mappers.ts:225` insertSop | 普通 INSERT | 否 | — | 按 id 回读 | 否 |
| 30 | `agent-os/action-execution-store.ts:59` | 普通 INSERT（先查幂等键） | 否（并发会抛） | — | 按 id 回读 | 否 |
| 31 | `agent-os/actions.ts:91` | 普通 INSERT（先查幂等键） | 否（并发会抛） | — | 按 id 回读 | 否 |
| 32 | `agent-os/goals.ts:74` | 普通 INSERT（先查幂等键） | 否（并发会抛） | — | 按 id 回读 | 否 |
| 33 | `agent-os/intelligence-store.ts:127` | 普通 INSERT（先查幂等键） | 否（并发会抛） | — | 按 id 回读 | 否 |
| 34 | `agent-os/intelligence-store.ts:229` | 普通 INSERT（先查幂等键） | 否（并发会抛） | — | 按 id 回读 | 否 |
| 35 | `agent-os/intelligence-store.ts:340` | 普通 INSERT（先查幂等键） | 否（并发会抛） | — | 按 id 回读 | 否 |
| 36 | `agent-os/memory.ts:85` | 普通 INSERT（先查幂等键） | 否（并发会抛） | — | 按 id 回读 | 否 |
| 37 | `agent-os/workflows.ts:77` | 普通 INSERT（先查幂等键） | 否（并发会抛） | — | 按 id 回读 | 否 |

> 严格逐文件计数：`agent-store` 12、`data-source-store` 2、`monitor-store` 2、`notification-store` 2、
> `workflow-mappers` 2、`agent-os` 8、其余单点 9 → **37 个使用点**。
> `agent-store.ts:131`（createAgentRunOnce）与 `task-store.ts:271`（linkEventToTask，本身**没有**
> `lastInsertRowid` 使用点、只有一条 `DO NOTHING` 语句）是本次改动的 2 处。

**表 B —— 全仓 13 条「可静默不写」的 INSERT，各自怎么拿 id**

| # | 语句 | 命中冲突时如何取 id |
|---|---|---|
| 1 | `agent-store.createAgentRunOnce` | **已改**：`DO NOTHING … RETURNING *`，无返回行 → 自然键回读 |
| 2 | `agent-store.createActionExecution` | 不读 id：`getActionExecutionByKey()` |
| 3 | `queue-store.pushJob` | `DO NOTHING … RETURNING *` → 命中返回行，否则自然键回读（范例） |
| 4 | `queue-store.pushJobs` | 同上（批量，`RETURNING *` + 未命中再查） |
| 5 | `data-source-store.createScheduledDataSourceSyncRuns` | 批量 `DO NOTHING … RETURNING *` + 未命中自然键回读 |
| 6 | `competitor-store.captureCompetitorDailyKpiSnapshot` | 不读 id：`readDailyKpiSnapshot(orgId, date)` 自然键回读 |
| 7 | `insight-event-store.claimReviewDueEvents` | 不读 id：按 `claim_id` 回读 |
| 8 | `review-embedding-store.claimReviewEmbeddingCache` | 不读插入 id：按 `(org, source, provider, model, dim, input_hash)` 回读 |
| 9 | `review-embedding-store.prepareReviewEmbeddingIndex` | 同上（自然键回读） |
| 10 | `task-store.linkEventToTask` | **已改**：`DO NOTHING … RETURNING *` → 否则自然键回读 |
| 11 | `sp-api-fact-store.promoteFacts`（第一遍） | `RETURNING *`（`returnRows` 回调按返回行计 created） |
| 12 | `bsr-history-migrations`（2 条） | 不读 id |
| 13 | `bsr-history-migrations` 第二条 | 不读 id |

**审计结论**：**37 个使用点里 0 处**属于「语句可静默不写 + 调用方信任 `Number(lastInsertRowid)`
去读写别的表」；13 条可静默不写的语句里**只有 2 条曾经读 id**（`createAgentRunOnce` 依赖 `changes`
守卫后才读、`linkEventToTask` 靠「反正不读」），都已改成 `RETURNING *`。
所以本次修的不是「现状有 bug」，而是**把这一类隐患从「靠人肉记住」变成「引擎层面不可能悄悄错」**
（SQLite 侧被吞掉的插入也返回 0），并把最脆的 2 处换成范例写法。

### A1.3 改了什么

1. **`store/sqlite-store-database.ts`（新增，薄适配层）**
   把 Store 用的 SQLite handle 包一层，只覆写 `run()` 的 `lastInsertRowid` 语义：
   语句 `changes === 0`（没写任何行）→ 返回 `0`，与 PG shim 一致；其余原样透传。
   由 `createStore(db)` 统一套上（`toStoreDatabase()`），PG handle 原样返回。
2. **`store/store-database.ts`**：给 `run()` 写清契约（`lastInsertRowid` 只在 `changes > 0` 时有意义；
   不许拿它当「已存在那一行的 id」；两种合法写法点名到 `queue-store.pushJob` 与
   `competitor-store.captureCompetitorDailyKpiSnapshot`）。
3. **`store/agent-store.ts`** `createAgentRunOnce`：`DO NOTHING` + `changes` 守卫 + `lastInsertRowid`
   → **`ON CONFLICT(...) DO NOTHING RETURNING *`**，用返回行；冲突分支仍按自然键回读（顺带省掉 1 次往返）。
   删除随之变成死代码的 `getRunRow()`。
4. **`store/task-store.ts`** `linkEventToTask`：`DO NOTHING` + 无条件回读 → **`DO NOTHING RETURNING *`**，
   命中时省掉一次 SELECT。

### A1.4 回归测试（`apps/api/src/store/last-insert-rowid-contract.test.ts`，6 用例）

| 用例 | 覆盖 |
|---|---|
| `reports no row id when SQLite swallows an insert on conflict` | **先红后绿**：裸 `node:sqlite` 在被吞掉的插入上返回陈旧 rowid（上表实测 `2`，指向无关行）→ 收紧后必须是 `0` |
| `hands back the existing row, never a stale id, for an idempotent agent run` | #3：两次同 idempotencyKey，中间插一条无关 run；断言第二次 `created=false`、id == 第一次、**不等于**无关行、`getAgentRun(id)` 的幂等键确实是 `run-key-1` |
| `returns the same queued job id when the deduplicating insert conflicts` | 队列范式：中间插另一个 slot，`pushJob` 第二次返回第一次的 id |
| `reuses the first daily KPI snapshot row instead of reporting a missing one` | `captureCompetitorDailyKpiSnapshot` 二次调用同值、表里只有 1 行 |
| `keeps the event/task link stable across repeated links` | #30：重复 link 结果相等、表里 1 行 |
| `still reports the real id for an insert that did write a row` | 反向保护：真正插入成功时 id 仍然有效（keyword / task / task_note） |

---

## A2 —— `listProducts` 每行 3 次子查询（PG 上是该接口主成本）

### A2.1 旧行为（逐行）

`listProducts` 对每行调用 `buildListItem`，每行执行：

1. `metricRows(…, limit: 30)` → ① `SELECT own_product_daily_metrics` ② `listSpApiProductSalesMetrics`
   （③ 若 manual 与 SP-API 同日期还有 override 审计查询）；
2. `eventPressure(asin, latestDate)` → 1 条；
3. `getSpApiProductEvidence` → ④ `sp_api_sales_traffic_daily` 最新行 ⑤ `sp_api_inventory_latest` 最新行。

即 **5–6 条 / 行**，默认 200 行页面 ≈ 1000–1200 次 PG worker 往返。

### A2.2 新行为（整页批量）

新增 `loadProductListContext(db, products, date)`，一次算出整页的
`{ metrics, pressure, evidence }`，然后 `buildListItem(product, context, date)` 只做纯计算：

| 旧（每行） | 新（整页） | 等价性依据 |
|---|---|---|
| manual 指标 `ORDER BY metric_date DESC LIMIT 30` | `ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY metric_date DESC) <= 30` | 唯一索引 `(product_id, metric_date)` 保证无并列，两写法同序同集 |
| SP-API 指标（`listSpApiProductSalesMetrics`） | 新增 `listSpApiProductSalesMetricsForProducts`（同一窗口函数 + 同样 `(business_date DESC, synced_at DESC, id DESC)` 排序） | 排序键逐字复制 |
| override 合并（`resolveEffectiveProductMetrics`） | **同一个函数** `resolveEffectiveProductMetricsForProducts`（它本来就支持多产品，250 个 key 一次审计查询）；单行路径也是调它 | 不可能漂移 |
| `eventPressure(asin, latestDate)` | 一条 `WITH targets AS (json 数组) … GROUP BY asin, from, to, event_level`；`from = date - 14 天` 在 JS 用 `offsetStoreDate` 算，SQL 里不做日期算术 | 参数窗口与原来完全一致；`asin+日期` 为 key，同 ASIN 不同日期不串 |
| SP-API 证据（sales 最新 + inventory 最新） | 新增 `getSpApiProductEvidenceForProducts`：两条 `ROW_NUMBER()` 查询，排序键与单行版一致 | 排序键逐字复制 |

实测语句数（计数门面，5 个产品各 5 天指标）：

```
listProducts(5 products)    statements: 6   rows: 5
listProducts(1 product, q)  statements: 6   rows: 1
```
→ **语句数固定 6，与页大小无关**（旧：1 + 每行 5–6）。

### A2.3 测试（`apps/api/src/store/product-store-list-batch.test.ts`，5 用例）

- `matches the per-row read path field by field`：3 个产品（含 35 天指标、SP-API 事实、override、同 ASIN 跨站点、
  无指标产品），逐条对比 `latestMetric / riskScore / opportunityScore / spApiEvidence` 与仍然逐行读取的
  `getProductDetail()` **深度相等**；
- `produces the same item for a one-row page as for the full page`：整页结果 vs `q` 过滤出的单行页面逐字段相等
  （证明批量大小不污染结果）；
- `keeps the 30-day window, the SP-API merge and the event-pressure window`：绝对值断言（最新指标日期、
  SP-API 证据值、14 天窗口内 P0 只算 1 条、窗口外那条不计、跨窗口不串）；
- `applies the same override merge as the single-row path`：`2026-08-02` 无 override → 取 SP-API 250；
  `2026-08-03` 有 `restore_on_sp_api_success=0` 的 override → 钉住 manual 133，且与 `getProductDetail` 相等；
- `keeps the statement count flat instead of growing with the row count`：语句数上界断言（≤8 且不随行数增长）。

### A2.4 影响面 / 未改

- `metricRows` / `eventPressure` / `getSpApiProductEvidence` / `listSpApiProductSalesMetrics` 保留（单产品读路径
  `getProductDetail`、`listProductDailyMetrics` 仍在用），签名未变。
- 新增的两个批量函数是 `sp-api-product-evidence.ts` 的新导出，不改旧导出语义。
- `SQL 闸门` warnings 53 → **54**：新增那 1 条是批量 inventory 的 `ORDER BY COALESCE(source_time, synced_at)`，
  与既有单行版同形态（同一「最新库存」语义无法用普通索引表达），不是新风险。

---

## A3 —— `mapCompetitor` 的 URL 兜底硬编码美国站

- 位置：`store/competitor-mappers.ts`（上一轮刚修过 4 个 tri-state 字段，改动在其后）
- 旧：`latestProductUrl: row.latest_product_url ?? \`https://www.amazon.com/dp/${row.asin}\``
  → `amazon.de` / `amazon.co.jp` 的竞品「打开 Amazon」指向美国站。
- 新：`row.latest_product_url ?? amazonProductUrl(row.marketplace, row.asin)`，
  其中 host 走 `@amazon-monitor/shared` 的 **`normalizeAmazonMarketplaceHost`**（与写入路径
  `upsertManual` / web 侧 `useCompetitorActions` 同一套归一化）：`amazon.com → www.amazon.com`、
  `www.amazon.de → www.amazon.de`、市场代码 `DE → www.amazon.de`。
  无法识别/历史脏值（任意 host、空串、`m.amazon.com`）继续回落到 `www.amazon.com`（**读路径绝不抛错**）。
- 兼容性：`amazon.com`、`www.amazon.com`、`US` 三种写法的输出与改动前**逐字节相同**
  （`https://www.amazon.com/dp/<asin>`）。
- 测试：`store/competitor-mappers.test.ts` 新增 4 用例（保留已存 URL / 美国三种写法逐字节不变 /
  `amazon.de`、`www.amazon.co.uk`、`JP` 按行内站点构造 / 历史脏值回落）。

---

## A4 —— `clampLimit(0)` 的语义统一

### A4.1 现状盘点（64 个调用点，三种落地）

| 落地 | 0 的含义 | 位置（计数） |
|---|---|---|
| ① 分页子句构造器：`limit > 0 ? LIMIT … : (offset ? LIMIT 大数 OFFSET : "")` | **不限制** | 13 处：`bsr-store` 76/160/202、`category-insight-store` 80/132/235、`category-snapshot-store` 109、`competitor-voc-store` 150、`detail-retry-store` 110、`insight-event-store` 370/600、`keyword-snapshot-store` 97/242、`operational-store` 132。另 `insight-event-store.claimReviewDueEvents`（`limit > 0 ? LIMIT`）与 `bsr-store.listBsrRankChanges` 的数组切片同属这类 |
| ② 沿用默认页大小：`clampLimit(x) \|\| DEFAULT` | **调用方默认** | 6 处：`category-price-store` 108（`\|\| 500`）、`notification-store` 132（50）、`operational-store` 279（50）、`queue-store` 400（50）、`report-store` 116/179（50） |
| ③ 直接绑进 `LIMIT ?` | **空页**（SQL 语义） | 其余约 43 处（`product-store`、`agent-store`、`review-*`、`data-source-*`、`agent-os/*` …） |

`routes/insight-events.ts:433/438/453/471` 与 `types.ts:448` 明确用 `limit: 0` 表示「先取全量、在内存里分页」，
所以 ① 的「0 = 不限制」是**写进契约的既有行为**，不能改；③ 的「0 = 空页」在路由 zod `min(1)` 之后不可达。

### A4.2 改了什么

1. **`store/sql-utils.ts`**：把契约写进 `clampLimit` 的注释（三种落地 + 何时才允许直接绑 `LIMIT ?`），
   并补一条「非有限数字（`NaN`/`Infinity`）也归 0」——`LIMIT ?` 绑 `NaN` 两个引擎都会报错，而契约上它只是
   「没给出有效上限」；`clampOffset` 同步。
2. **修 1 处真矛盾**：`bsr-store.listBsrRankChanges`
   ```ts
   // 旧：0 → 全量但连同 offset 一起丢弃；负数 → clampLimit(-1)=0 → slice(offset, offset+0) = 空
   return filter.limit ? changes.slice(offset, offset + clampLimit(filter.limit)) : changes;
   // 新：与同一文件的 listBsrRankHistory/listBsrSnapshotQuality 的 ① 口径一致
   const limit = clampLimit(filter.limit);
   return limit > 0 ? changes.slice(offset, offset + limit) : changes.slice(offset);
   ```
   - `limit=0`：行为不变（仍全量），但 `offset` 现在生效 —— `/api/bsr/changes?offset=N`（不带 limit）
     此前**静默忽略 offset**，是 bug；
   - `limit<0`：由「空页」改为「不限制」（与 `clampLimit` 契约一致）；
   - `limit>=1`：行为不变。
3. 其余调用点**未改**（它们的 0 语义要么已被契约固定，要么路由层不可达），只在注释里点名三种落地。

### A4.3 测试（`apps/api/src/store/clamp-limit-contract.test.ts`，6 用例）

- `maps missing and non-positive values to 0` / `keeps positive values and applies the upper bound`（含 `NaN`/`Infinity`/上限）；
- `(① 不限制) insight event lists return every row for limit 0`：`limit: 0` → 全量、`offset` 仍生效、`listReviewDueEvents` 同；
- `(① 不限制) bsr change/history lists keep offset when no limit is given`：0/负数 → 不限制，offset 生效；
- `(② 沿用默认值) job lists fall back to their page size`：`listJobs(0)` == `listJobs(50)`，offset 生效；
- `(③ 直接绑 LIMIT) product page size 0 is an empty page`：把 ③ 的行为显式钉住（并说明这正是路由必须 `min(1)` 的原因）。

---

## A5 —— `ensureColumn` 重复 + `resetQueue` 死代码

### A5.1 `ensureColumn` 去重（`store/db.ts`）

- 事实：`initSchema` 里 94–144 行与 157–205 行两段 `ensureColumn` 有 **42 行完全重复**
  （队列、任务日志、`data_source_sync_runs`、`sp_api_*`、关键词/类目监控、detail retry）。
- 改法：保留 `createTables` **之前**那段（它必须先跑，否则已有老库缺列会让 `CREATE INDEX` 失败），
  删掉 `createTables` 之后那段里的重复项；第二段只留「createTables 之后才出现的表/列」
  （`agent_messages.sdk_item_json`、`product_inventory_settings.*`、`amazon_keyword_serp_snapshot.bsr_rank`）。
- 行为：不变（`ensureColumn` 幂等 + 有列缓存；被删的每一条在第一段都已存在）。
- 测试：`store/init-schema-column-backfill.test.ts`
  - `adds every column the store expects to a pre-migration database`：用「迁移前旧表形态」（缺 `org_id`、`force_refresh`、
    11 个 task-log 遥测列、12 个 `data_source_sync_runs` 列…）跑 `initSchema`，逐列断言已补上，并断言队列唯一索引仍在；
  - `is idempotent: a second initSchema adds nothing and keeps every column`。

### A5.2 `resetQueue` 删除（**破公开契约，理由如下**）

- 事实：全仓（`apps/api` / `apps/web` / `packages` / `scripts`）grep `resetQueue` 只有 3 处命中：
  `store/types.ts:824`（接口声明）、`store/queue-store.ts:24`（`Pick<…>` 成员）、`store/queue-store.ts:423`（实现）。
  **零调用点、零测试**，且实现是 `DELETE FROM amazon_collect_job_queue`（无 org 过滤 = 跨租户清空）。
  需要「清库」的地方走 `store.reset()`（`store.ts:153`，显式列出所有表且包在事务里）。
- 处理：`types.ts` 签名、`queue-store.ts` 的 `Pick` 成员与实现一起删除。
- 影响面核对：
  - `npx tsc --noEmit`：**exit 0**（无任何引用方报错）；
  - `npm run verify:openapi-routes`：missing **0** / undocumented **0** / duplicate **0**（294 路由），
    说明它从未映射到 HTTP 路由，删除不会变成 missing 路由；
  - `npm run verify:db:postgres-schema`：只比对表/列，与 Store 方法签名无关（本次也没有新增表/列）。

---

## A6 —— 队列唯一索引每次启动 DROP + 全表去重 + CREATE

### A6.1 旧行为

- `store/db.ts`（原 145 行）每次启动 `DROP INDEX IF EXISTS idx_queue_dedup_active`；
- `store/schema/queue-schema.ts` 的 `queueSchemaSql`（每次 `createTables` 都 exec）随后执行
  `DELETE FROM amazon_collect_job_queue WHERE id NOT IN (…) AND status IN (…)` + `CREATE UNIQUE INDEX …`。
- 效果：**每个进程启动都给队列表付一次全表扫描 + 重建索引**（队列表是运行时热点）。

### A6.2 新行为（照 `operational-scope-migrations.ts` 的既有做法）

- `queueSchemaSql` 不再包含那两条「去重 + 建唯一索引」语句；
- 新增 `ensureQueueDedupIndex(db): boolean`（`store/schema/queue-schema.ts`）：
  1. `PRAGMA index_list` → 必须存在、`unique=1`、`partial=1`；
  2. `PRAGMA index_info` → 列顺序必须精确等于 `(org_id, task_type, target_id, date, force_refresh)`；
  3. `sqlite_master.sql` → 部分索引谓词归一化后必须等于 `status IN ('pending', 'processing')`
     （`PRAGMA` 不返回 WHERE，只能从 DDL 文本取）；
  4. 三条全过 → **直接返回 false（跳过）**；否则在事务里 `DROP` + 去重 `DELETE` + `CREATE UNIQUE INDEX`，返回 true。
- `createTables(db)` 在 `db.exec(schemaSql)` 之后调用 `ensureQueueDedupIndex(db)`；`db.ts` 里那行 `DROP INDEX` 删除。
- 判据成本 ≈ `sqlite_master` + 两个 PRAGMA（~0.02ms），重建成本 = 全表扫描 + 索引构建。
- **只影响 SQLite 启动路径**：`createTables` 只接受 `DatabaseSync`，PG 从不调用它。

### A6.3 与 PG 专属索引的关系（lead 复核点）

- PG 的队列唯一索引在静态文件 `store/postgres-schema.sql:2054`（与本次 SQLite 门禁的列/谓词完全一致），
  由 `openServiceStore()` 在「schema 不存在时」一次性建出；`service-store.ts:37` 另外只建
  `idx_queue_pending_claim_order`（不同索引）。
- `store/schema/postgres-indexes.ts` 全部是 PG 专属的表达式/GIN 索引（`idx_bestseller_market_norm` 等 6 个），
  **不含** `idx_queue_dedup_active`，也不碰 `amazon_collect_job_queue`。
- 两条路径没有重复逻辑：SQLite 走 `createTables → ensureQueueDedupIndex`，PG 走
  `postgres-schema.sql + applyPostgresIndexes`，互不调用；我的门禁里没有一句 PG 可执行的 SQL
  （`PRAGMA` / `sqlite_master` 都在 `DatabaseSync` 专属函数里，`verify:db:postgres-sql` 的 errors 仍为 0）。

### A6.4 测试（`apps/api/src/store/queue-dedup-index.test.ts`，6 用例）

| 用例 | 覆盖 |
|---|---|
| `creates the dedup index during initSchema` | 形态正确 + 第二次判定返回 false（达标即跳过） |
| `skips the rebuild on the startup path once the index shape is current` | **先红后绿**：第二次 `initSchema` 的 `exec` 里不得再出现 `DELETE FROM amazon_collect_job_queue` / `DROP INDEX … idx_queue_dedup_active`（旧实现每次都有） |
| `rebuilds the index when the column order is wrong` | 列顺序错 → 重建 |
| `rebuilds the index when the partial-index predicate drifted` | 谓词 `status = 'pending'` → 重建 |
| `rebuilds as a unique index when an equivalent non-unique index exists` | 非唯一 → 重建 |
| `dedupes legacy active rows before recreating the unique index` | 先删索引造 3 条活跃重复行 + 1 条终态行 → 去重后剩 2 行、唯一约束真的生效 |

---

## 验证结果

> 过程说明：22:17:16 工作树被并行进程改坏（`apps/api/src/routes/` 下 6 个文件被重写成单行，
> 其中 `categories.ts` / `competitors.ts` / `insights.ts` / `operations.ts` 出现 `TS1005 '}' expected`），
> 导致当时那次 `tsc` 与全量单测在**路由文件**上失败（52 文件 transform 失败、1217 用例全过、0 断言失败）。
> 该问题已于 22:22 左右由对方修复，随后**重跑全部通过**。这些文件不在本任务写范围（store 域），我未修改。

| 命令 | 结果（最终一次，22:23） |
|---|---|
| `cd apps/api && npx tsc --noEmit` | **exit 0**（无输出） |
| `npm --workspace @amazon-monitor/api run test:unit` | **183 文件 / 1519 用例全绿，exit 0**（基线 173 / 1258；本轮新增 6 个测试文件 + 27 用例，其余增量为工作树里其它小组已有改动） |
| `npx vitest run src/store src/agent-os` | **51 文件 / 228 用例全绿** |
| 新增/改动的定向用例 | `last-insert-rowid-contract` 6 ✓、`product-store-list-batch` 5 ✓、`clamp-limit-contract` 6 ✓、`queue-dedup-index` 6 ✓、`init-schema-column-backfill` 2 ✓、`competitor-mappers` 7 ✓ |
| `npm run verify:db:postgres-sql` | **errors 0**；warnings 53 → **54**（新增 1 条 = A2 批量 inventory 的 `COALESCE(source_time, synced_at)` 排序，与既有单行版同形态，不是新风险）；sqlite-confined 126；style notes 187；ROUND-TRIP 7（无变化） |
| `npm run verify:db:postgres-schema` | **未能执行**：`127.0.0.1:55432` **ECONNREFUSED**（本机无 docker、无本地 PG 服务监听；两次尝试均失败）。本次改动**不新增表/列**，只改 SQLite DDL 启动逻辑与查询形态，漂移风险为 0，但仍标「未验证」 |
| `npm run verify:openapi-routes` | ok=true，missing **0** / undocumented **0** / duplicate **0**，294 路由（确认 `resetQueue` 与路由无关） |
| A2 语句数实测（计数门面） | `listProducts` 5 行 = **6 条语句**、1 行 = **6 条语句**（旧：1 + 每行 5–6） |
| `npm run verify:openapi-routes` | ok=true，missing **0** / undocumented **0** / duplicate **0**，294 路由（确认 `resetQueue` 与路由无关） |

---

## lead 三个复核点

### 1. `store/sqlite-store-database.ts` 是谁构造的？所有 SQLite 路径都经过它吗？为什么不只改文档 + 两个调用点？

**构造点**：`createStore(db)` 的第一行（`apps/api/src/store.ts:104`）——`const db = toStoreDatabase(rawDb);`。
管理器位置：
- `openAppStoreHandle()` → `createStore(db)`（桌面/测试入口）；
- `openAppStore()` → 同上；
- 约 200 处测试直接 `initSchema(db); createStore(db)`。
`toStoreDatabase()` 对 `dialect === "postgres"` 的 handle **原样返回**（PG shim 已是 0 语义），
对已包过的 handle 用 WeakSet 去重，其余才包。

**是不是所有 SQLite 路径**：
- 走 **Store 对象** 的读写（所有 store 方法、迁移里通过 store 的部分）→ 全部经过这层；
- **不经过**：`AppStoreHandle.db`（裸 `DatabaseSync`，`initSchema`/DDL/PRAGMA/`runtime-pruner` 等直接拿 handle 的路径）
  与测试里的直接 SQL。这是有意的：这些路径不消费「插入后拿 rowid 去读另一张表」的语义，
  而包住它们意味着要给 `DatabaseSync` 的所有 API 做转发（`iterate`/`setReadBigInts`/`exec` 里的多语句…），
  那才是真的第二条路径。**PG 完全不受影响。**

**完整行为对照表**（唯一差异就是 `run().lastInsertRowid`；其余 1:1 转发同一个 `StatementSync`/连接）：

| 调用 | 旧 = 裸 `DatabaseSync` | 新 = `sqliteStoreDatabase(db)` | 差异 |
|---|---|---|---|
| `db.prepare(sql)` | `StatementSync` | `{ all, get, run }` 代理同一个 `StatementSync` | 无（调用面收窄到 `StoreStatement` 已声明的 3 个方法） |
| `stmt.all(...)` | 原生 | 原生（同一 statement） | 无 |
| `stmt.get(...)` | 原生 | 原生（同一 statement） | 无 |
| `stmt.run(...)` | `{ changes, lastInsertRowid: 连接上一条 rowid }` | `{ changes, lastInsertRowid: changes === 0 ? 0 : 原生值 }` | **仅此一处** |
| `db.exec(sql)` | 原生（支持多语句 / DDL / PRAGMA） | 原生转发 | 无 |
| `db.close()` | 原生 | 原生转发（store 路径不调用） | 无 |
| `db.transaction` | 不存在 | 不存在 → `withTransaction` 仍走 SAVEPOINT | 无 |
| `db.dialect` | `undefined` | `undefined` → 所有 SQLite 分支 / `json_each` 不变 | 无 |

**为什么不能只改「接口文档 + 两个受影响调用点」**：
- 文档 + 两个调用点只能保住**今天的**两处；这类隐患的本质是「下一次有人写
  `ON CONFLICT DO NOTHING` 再读 id」时，**SQLite 会静默给出另一行的 id**（PG 给 0），
  两引擎行为继续分叉，文档拦不住。改完这层之后，同样的错误写法在 SQLite 上也会拿到 0，
  要么立刻 `WHERE id = 0` 查不到（显性失败），要么被契约测试拦下——这是「让错误不可能悄悄发生」
  而不是「修一次」。
- 另外它顺手让 **A1 的契约测试能先红后绿**（裸 `node:sqlite` 返回陈旧 rowid → 包装后为 0），
  否则这条语义只能靠「读代码相信」。
- 成本：40 行纯转发，没有第二套 SQL 实现。如果你评估后仍认为不该引入，**回退成本是 3 行**
  （`store.ts` 恢复 `const db = rawDb;`、删文件、A1 的引擎级测试改为标注「PG 侧语义」），
  其余 A1 改动（2 处 `RETURNING *` + 文档 + 契约测试）不受影响。

### 2. `lastInsertRowid` 语义变更的爆炸半径

- 变更只在「语句写了 0 行」时生效，因此**只可能影响 `changes === 0` 时读 id 的代码**。
- 全仓 `ON CONFLICT … DO NOTHING` 语句共 **13 条**（逐条见 §A1.2 表 B）：其中
  `queue-store.pushJob` / `pushJobs`、`data-source-store` 批量、`sp-api-fact-store.promoteFacts`
  用 `RETURNING *`；`competitor-store`、`insight-event-store`、`review-embedding-store`（2 条）、
  `bsr-history-migrations`（2 条）不读 id、按自然键重读；`agent-store.createActionExecution` 只按幂等键回读。
  **真正读了插入 id 的只有 2 条**：`agent-store.createAgentRunOnce`、`task-store.linkEventToTask`，
  都已改成 `RETURNING *`。
- 剩下 35 个使用点为什么不受影响（逐条见 §A1.2 表 A）：
  - **34 处是普通 INSERT**（无 `ON CONFLICT` 子句）→ 撞唯一约束会抛错，语句要么真的写入并返回真实 id、
    要么抛异常，不存在「写 0 行却继续用 id」的路径；
  - `data-source-store.createDataSourceSyncRun` 是「普通 INSERT + `catch(唯一冲突)` → 按自然键回读」，
    catch 分支不读 id（另有 PG 事务内的残留风险 §R2）；
  - 3 处非使用点（`data-source-store.ts:195` 的局部类型注解、`postgres-database.ts:66` 的 shim、
    `store-database.ts:7` 的接口声明）不消费该值。
- 结论：**对现有代码零行为变化**——`changes` 的数值未变，`changes > 0` 时的 `lastInsertRowid` 也未变，
  所以任何「先判 `changes` 再用 id」的写法完全等价；唯一被改写的场景（`changes === 0` 时读 id）
  本来就是错的（旧值是陈旧 rowid / 0）。

### 3. `resetQueue` 删除的确认

- `store/types.ts` 的签名已删（原第 824 行 `resetQueue(): void;`），`queue-store.ts` 的 `Pick` 成员与实现一并删除；
  全仓 grep 已无 `resetQueue`。
- `verify:db:postgres-schema`：与 Store 方法签名无关（只比对 `postgres-schema.sql` 与代码期望的表列），
  且本次未新增/删除任何表或列 → 不受影响（该命令本环境无法运行，见 §验证结果）。
- `verify:openapi-routes`：**ok=true，missing 0 / undocumented 0 / duplicate 0**（294 路由）→ 它从未映射到路由。

---

## 修复清单（本轮改动文件）

| 文件 | 改动 | 测试 |
|---|---|---|
| `apps/api/src/store/sqlite-store-database.ts` | **新增**：Store 用的 SQLite 薄适配层（仅覆写 `run().lastInsertRowid`，`changes === 0 → 0`）；`toStoreDatabase()` 对 PG handle 原样返回 | `store/last-insert-rowid-contract.test.ts` |
| `apps/api/src/store/store-database.ts` | `run()` 的 `lastInsertRowid` 契约注释（A1） | 同上 |
| `apps/api/src/store.ts` | `createStore()` 入口套适配层（A1） | 全量（183 文件） |
| `apps/api/src/store/agent-store.ts` | `createAgentRunOnce` 改 `DO NOTHING … RETURNING *`；删除死函数 `getRunRow`（A1） | `last-insert-rowid-contract.test.ts` |
| `apps/api/src/store/task-store.ts` | `linkEventToTask` 改 `DO NOTHING … RETURNING *`（A1） | 同上 |
| `apps/api/src/store/sp-api-product-evidence.ts` | 新增 `getSpApiProductEvidenceForProducts` / `listSpApiProductSalesMetricsForProducts`（A2） | `product-store-list-batch.test.ts` |
| `apps/api/src/store/product-store.ts` | `listProducts` 整页批量（`loadProductListContext` + `buildListItem(product, context)`）（A2） | 同上（含语句数上界断言） |
| `apps/api/src/store/competitor-mappers.ts` | `latestProductUrl` 兜底按 `marketplace` 构造 + `amazonProductUrl` / `amazonStorefrontHost`（A3） | `competitor-mappers.test.ts`（+4 用例） |
| `apps/api/src/store/sql-utils.ts` | `clampLimit` / `clampOffset` 契约注释 + 非有限数字归 0（A4） | `clamp-limit-contract.test.ts` |
| `apps/api/src/store/bsr-store.ts` | `listBsrRankChanges` 的 0/负数/offset 语义与 `clampLimit` 契约对齐（A4） | 同上 |
| `apps/api/src/store/db.ts` | 删除 42 行重复 `ensureColumn`（A5）；删除 `DROP INDEX idx_queue_dedup_active`（A6） | `init-schema-column-backfill.test.ts`、`queue-dedup-index.test.ts` |
| `apps/api/src/store/types.ts` | 删除 `resetQueue()` 签名（A5，破契约，理由见 §A5.2） | 全量 + `verify:openapi-routes` |
| `apps/api/src/store/queue-store.ts` | 删除 `resetQueue` 实现与 `Pick` 成员（A5） | 同上 |
| `apps/api/src/store/schema/queue-schema.ts` | 唯一索引从 `queueSchemaSql` 拆出 + `ensureQueueDedupIndex()` 形态门禁（A6） | `queue-dedup-index.test.ts` |
| `apps/api/src/store/schema.ts` | `createTables` 在 exec 之后调 `ensureQueueDedupIndex`（A6） | 同上 |
| 新增测试 | `last-insert-rowid-contract.test.ts`(6)、`product-store-list-batch.test.ts`(5)、`clamp-limit-contract.test.ts`(6)、`queue-dedup-index.test.ts`(6)、`init-schema-column-backfill.test.ts`(2)；`competitor-mappers.test.ts` +4、`queue-store.test.ts` 1 行适配 | — |
| 报告 | `docs/code-review/store-p2.md` | — |

> 未提交、未 revert/stash；未触碰 `data/amazon-monitor.sqlite`；未改 routes / web / shared / scripts / AGENTS.md / package.json。

---

## 遗留风险（本轮未处理，建议下一轮）

- **R1（本环境）PG 不可达**：`verify:db:postgres-schema` 与任何「真实 PG 行为」验证都没跑成。
  特别是 A1 的 PG 侧语义（`DO NOTHING` → 无 RETURNING 行 → 0）只有代码证据，没有运行时证据；
  建议 CI 里补一条「插入被冲突吞掉」的契约测试（PG 实例门禁）。
- **R2 `data-source-store.createDataSourceSyncRun` 的 catch 分支**：现在是「普通 INSERT 撞唯一约束 → catch → 自然键回读」。
  在 **PG 事务内**，一条语句报错会让整个事务进入 aborted 状态，随后的 SELECT 会以
  `current transaction is aborted` 失败；SQLite 没有这个问题。当前调用点（`routes/data-sources.ts`、
  `services/data-source-import-runner.ts`）都不在事务里，所以现状安全；建议后续改成
  `ON CONFLICT(...) DO NOTHING RETURNING *`（与 A1 同款），彻底去掉 catch 依赖。
- **R3 `agent-os` 的「先查幂等键再 INSERT」**：并发下仍会撞唯一约束抛错（**响亮失败**，不会串行写错），
  本轮按 A1 的「id 语义」判定为不危险，但幂等性在并发下不是 100% 成立，建议后续统一成
  `ON CONFLICT DO NOTHING RETURNING *` + 自然键回读（8 处）。
- **R4 `listProducts` 的 override 审计查询**：`resolveEffectiveProductMetricsForProducts` 按 250 个
  `(product_id, effective_date)` 分块，页内「manual 与 SP-API 同日」的组合很多时仍是每 250 个一次往返
  （200 行 × 30 天理论上限 6000 → 24 次）。实测常见数据下是 1 次；如果未来出现大批量同日数据，
  可以改成 `WHERE (product_id, effective_date) IN (SELECT … FROM jsonb_array_elements)` 单语句。
- **R5 `clampLimit` 的 ③ 类调用点（约 43 处）**：春节期间仍可能被内部调用方以 `limit: 0` 命中而返回空页；
  契约已写清「只在该方法保证 limit ≥ 1 时才直绑 `LIMIT ?`」，但没有静态闸门。建议后续加一条 lint/test，
  禁止「`clampLimit(...)` 直接进 `LIMIT ?`」，或统一提供 `limitClause()` helper。
