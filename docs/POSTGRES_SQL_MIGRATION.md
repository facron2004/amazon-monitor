# PostgreSQL 迁移收口报告（2026-12-05）

本轮目标：把项目里**所有仍带着 SQLite 写法、并且会打到 PostgreSQL 上的 SQL** 全部找出来并修掉，同时建立可重复的语法/结构/性能闸门，保证不会再有「SQLite 写法在 PG 上退化成慢查询」的情况悄悄回归。

配套文档：[POSTGRES_SQL_AUDIT.md](POSTGRES_SQL_AUDIT.md) 记录逐条 SQL 的 `EXPLAIN (ANALYZE, BUFFERS)` 证据与建议索引。

---

## 0. 结论速览

| 项目 | 结果 |
| --- | --- |
| 首轮扫描报出的 68 条 error | 58 条是测试/夹具/SQLite 专用工具（现在归类为 `sqlite-confined`，允许）；**10 条是真缺陷，已全部修复，复跑 0 条** |
| 静态扫描覆盖面 | 390 个文件 / 1091 条 SQL 字面量 |
| 表 / 列迁移完整性 | 87 张表、**0 缺失列**（`postgres-schema.sql` 与代码期望逐列一致） |
| 逐行往返（N+1）热点 | 初筛 32 处（含误报）→ 实测 14 处 → 修复后剩 7 处，且都为有界小集合 |
| 评论批量导入（1000 条文档） | **892.9 ms → 178.3 ms（5.0x）** |
| 路由级 PG 冒烟 | **179 条路由全绿**，0 个 5xx，0 个 PG 错误签名 |
| 全量测试 | `npm run test:unit` 退出码 0 — 五个工作区 **326 文件 / 2303 用例**（api 173/1258） |

---

## 1. 背景：现在到底是什么架构

代码库里有两套引擎，共用同一套 Store 接口（`apps/api/src/store/store-database.ts` 的 `StoreDatabase`）：

| 引擎 | 入口 | 状态 |
| --- | --- | --- |
| **PostgreSQL 16+** | `openServiceStore()` → `PostgresDatabase` | 独立 API / Worker / 采集 CLI 的唯一引擎 |
| SQLite（`node:sqlite`） | `openAppStoreHandle()` → `DatabaseSync` | 只服务 Electron 桌面版与单元测试；桌面版已停止维护 |

`PostgresDatabase` 是**同步 shim**：每条语句通过 `MessageChannel` 交给 worker 线程执行，主线程用 `Atomics.wait` 阻塞等结果。这个设计保住了原 Store 接口的同步语义（`prepare().all()/get()/run()`、`transaction()`），代价是**每条语句一次真实往返**。本机实测：

| 语句形态 | 单次成本 |
| --- | --- |
| `INSERT`（autocommit） | 0.394 ms |
| `SELECT` | 0.222 ms |
| 事务内任意语句 | 0.220 ms |

这条数字是后面所有性能判断的基准：**在 SQLite 上几乎免费的「循环里写一行」，在 PG 上是 O(N) 次 0.2–0.4 ms 的往返。**

---

## 2. 本轮发现的问题与修复

### 2.1 共享模块里的 SQLite 专有语法（真缺陷，已修）

这些文件**不是** SQLite 专用模块，却被 PG 路径复用，里面的 SQLite 写法在 PG 上会直接报错（或静默错语义）。

| 文件 | 问题 | 修复 |
| --- | --- | --- |
| `store/migration-utils.ts` | `PRAGMA table_info`、`sqlite_master` 查表存在性、`INSERT OR REPLACE` | 列集合改走 `information_schema.columns`（PG）/ `PRAGMA`（SQLite）；表存在性改走 `to_regclass()`；写入改 `INSERT … ON CONFLICT (metadata_key) DO UPDATE`（两库通用） |
| `store/action-insight-migrations.ts` | `SELECT … FROM sqlite_master` 判断唯一索引是否存在 | PG 走 `pg_indexes`，SQLite 保持不动 |
| `store/brand-matrix-quality-migration.ts` | `PRAGMA table_info` 补列 | 入口 `if (usesPostgresSchema(db)) return;`（PG 的列由 `postgres-schema.sql` 提供，无需修补） |
| `agent-os/schema.ts`<br>`agent-os/intelligence-schema.ts`<br>`agent-os/action-execution-schema.ts` | DDL 里 `INTEGER PRIMARY KEY AUTOINCREMENT` | `initialize*Schema()` 入口统一 `if (usesPostgresSchema(db)) return;`，把原本只在调用方存在的守卫下沉到函数内 |

新增 `sql-utils.ts` 的 `usesPostgresSchema(db)` 作为唯一的「是否 PG」判断入口，避免各处重复写 `db.dialect === "postgres"` 时写出反向比较。

### 2.2 逐行 SQL（N+1）——PG 上真正的速度杀手（已修 3 处）

| 位置 | 原来 | 现在 | 效果 |
| --- | --- | --- | --- |
| `store/review-document-store.ts` `importReviewDocuments` | 每条文档 1 次 `SELECT` + 1 次 `INSERT` | 每 100 条：1 次批量存在性探测 + 1 条 `INSERT … VALUES(…)×100 ON CONFLICT` | **892.9 ms → 178.3 ms（1000 条，5.0x）** |
| `store/review-embedding-store.ts` `publishReviewEmbeddingIndex` | 每个 chunk 1 次 cache 查询 + 1 次 INSERT | 整批一次 `(id, input_hash)` 配对查询 + 批量 INSERT | chunk 数 ×2 次往返 → 2 次 |
| `store/review-embedding-store.ts` 其它两处循环 | 同上的逐行写法 | 同上 | 同上 |

修复用的是既有的 `insertRowsInBatches(db, insertSql, items, bindRow, conflict)`（`store/sql-utils.ts`）：PG 批大小 100，SQLite 20，并在批内按冲突键去重，避免 PG 不允许的「一条 INSERT 重复更新同一行」。

### 2.3 jsonb 逐行展开过滤 → 包含运算符（已修，实测 360 ms → 0.08 ms）

`insight-event-store.ts` 的 `attributionTag` / `strategyTag` 过滤原本写成：

```sql
EXISTS (SELECT 1 FROM jsonb_array_elements_text(CAST(col AS jsonb)) WHERE value = ?)
```

这是典型的「SQLite `json_each()` 直译」：在 PG 上是一个**逐行 set-returning function**。审计实测 2 万条事件时执行计划是 `Function Scan … loops=20000`，单次过滤 **360.3 ms**。

改成包含运算符后语义等价（数组是否含某元素），但由执行器直接完成：

```sql
CAST(col AS jsonb) @> CAST(? AS jsonb)     -- 参数是 '["PRICE_DRIVEN"]'
```

配合 §2.4 的 GIN 索引，实测 **0.08 ms**（`Bitmap Index Scan`，`Index Cond: ((attribution_tags_json)::jsonb @> '["PRICE_DRIVEN"]'::jsonb)`）。SQLite 分支保持 `json_each` 不变，参数编码由 `jsonArrayContainsParam()` 按方言处理。

### 2.4 PostgreSQL 专属索引（已加）

`postgres-schema.sql` 由 SQLite schema 生成，表达不了 PG 的表达式索引 / GIN，所以新增 `store/schema/postgres-indexes.ts`，由 `openServiceStore()` 在启动时应用（`CREATE INDEX IF NOT EXISTS`）。每条索引单独包在一个 savepoint 里：任何一条失败（例如某行 JSON 非法）只降级成一条 warning，**不会阻塞服务启动**。

| 索引 | 解决什么 | 实测（审计） |
| --- | --- | --- |
| `idx_bestseller_market_norm`<br>`idx_serp_market_norm`<br>`idx_review_docs_market_norm` | `whereMarketplace()` 的 `LOWER(REPLACE(col,'www.',''))` 谓词只能用 seq scan | 42.49→4.50 ms / 22.45→2.10 ms / 7.79→0.14 ms |
| `idx_insight_feed_order` | 洞察流按 `event_date, level, score, updated_at` 排序触发 `Incremental Sort` | 深页 94.51→26.05 ms |
| `idx_insight_tags_gin`<br>`idx_insight_evidence_tags_gin` | §2.3 的 `@>` 过滤需要 GIN 才能变索引扫描 | 360.30→0.08 ms |

大表在线部署时应先手工用 `CONCURRENTLY` 建好（文件里每条 `sql` 就是可直接执行的语句）。审计里另外建议的 `idx_competitor_order` **没有加**：它在 `listCompetitors` 补上 `LIMIT` 之前不会被规划器采用。

### 2.5 剩余的有界循环（评估后保留）

| 位置 | 迭代规模 | 判断 |
| --- | --- | --- |
| `store/review-issue-store.ts:29` | 每条文档的标注标签数（人工/模型标注，通常 < 50） | 保留；每次标注 ≤ 4×标签数 次往返 |
| `store/collection-freshness-store.ts:136` | 固定 3 种 task_type | 保留 |
| `store/sp-api-fact-store.ts:142` | 按 `(org,source,run,store)` 去重，一次同步通常 1 组 | 保留 |

已明确**不是**问题的写法：`for (let offset = 0; …; offset += CHUNK)` 这类分块循环、`for (const row of db.prepare(…).all())`（语句只执行一次，循环遍历结果集）——闸门都已区分，不再误报。

---

## 3. 三道闸门（可重复执行）

### 3.1 `npm run verify:db:postgres-sql` — 方言闸门（静态，不需要数据库）

扫描 `apps/api/src`、`packages/shared/src`、`scripts` 下**所有** SQL 字面量，用 TypeScript AST 判断每条语句所处的方言上下文：

- **SQLite 专用模块**（`imports node:sqlite`、测试文件、迁移/备份/基准工具）里的 SQLite 语法 → `info`，允许；
- 共享代码里的 SQLite 语法 → **`error`**，构建失败；
- PG 可达语句另做两类检查：`postgres-hazard`（`LIKE '%…%'`、`NOT IN (SELECT …)`、`COALESCE(col,x)=COALESCE(col,x)` 等）与 `non-sargable`（`LOWER/TRIM/CAST/COALESCE/REPLACE/SUBSTR` 包住列且出现在谓词里）；
- **round-trip 段**：列出所有「在循环里 prepare 语句」的位置，并区分批量循环与结果集遍历。

```bash
npm run verify:db:postgres-sql              # 闸门（error 时退出码 1）
npm run verify:db:postgres-sql -- --verbose # 附带 SELECT * 等风格提示
```

当前输出：`errors: 0 / warnings: 53 / sqlite-confined: 116 / style: 184 / round-trip: 7`。

### 3.2 `npm run verify:db:postgres-schema` — 表结构漂移闸门（需要可达 PG）

PG 的 schema 是静态文件 `apps/api/src/store/postgres-schema.sql`（2363 行），而 SQLite 的 schema 由 `createTables + ensureColumn` 在运行时演进。两者一旦分叉，桌面库迁到 PG 后就会出现「代码写一列、库里没有」。

脚本把**代码当前期望的** PG schema（由 `postgresSchema()` 从 SQLite 应用 schema 生成）与**签入文件**分别在临时 schema 里建出来，再逐表比较 `information_schema` / `pg_constraint` / `pg_indexes`。

```bash
DATABASE_URL=postgresql://… npm run verify:db:postgres-schema           # --verbose 看索引差异
```

当前输出：`87 tables / 0 missing columns`，3 个「缺索引」是 `service-store.ts` 启动时补建的三条（低价值索引、评论历史索引、队列 claim 顺序索引），属设计如此。

### 3.3 `npm run verify:db:postgres-routes`（`scripts/verify-postgres-routes.mjs`）— 运行时全路由冒烟（需要可达 PG）

从**运行中的 Express 应用**内省路由表（不是手写清单，新路由自动纳入），在一次性 schema 里种好 42 组夹具后逐条打真实 HTTP：

- 179 条路由（170 GET + 9 个只读/重算 POST）全部 2xx；
- 校验响应体里不出现任何 PG 错误签名（`syntax error`、`… does not exist`、`operator does not exist`、`invalid input syntax`、`violates … constraint`、`current transaction is aborted` 等）；
- 输出每条的延迟与字节数，附 10 条最慢路由；
- 负向对照：故意给错密码时探针会以非 0 退出，证明「全绿」不是假阳性。

```bash
DATABASE_URL=postgresql://… node scripts/verify-postgres-routes.mjs
# PGSCAN_STRICT=1 让 404 也算失败；PGSCAN_KEEP_SCHEMA=1 保留现场 schema
```

### 3.4 既有闸门（本轮复用）

```bash
npm run verify:db:postgres        # 官方运行时冒烟：schema + 登录 + 仪表盘 + 双连接队列锁 + Worker + 全文检索
npm run migrate:db:postgres       # SQLite → PG 一次性搬运
npm run test:unit                 # 五工作区全量测试
```

---

## 4. 迁移完整性核对（为什么说「没有漏迁的表/列」）

`verify:db:postgres-schema` 把两条链路各自建表后逐列比较：

- **签入文件** `postgres-schema.sql`：服务端启动时一次性应用；
- **代码期望**：`postgresSchema()` 从 `initSchema` 跑出来的 SQLite schema + 运行时 `ensureColumn` 补的列生成。

结果：87 张表一一对应，**列集合 0 差异**。这意味着 `ensureColumn` 这些年攒下的列（关键词快照 20+ 列、竞品池 20+ 列、`sp_api_*` 的 `source_document_id`/`content_hash` …）在 PG 侧都真实存在，不会出现「桌面库迁过去以后写 `column X` 不存在」。

数据搬运路径（`scripts/migrate-sqlite-to-postgres.ts`）另外保证：`PRAGMA quick_check` + `foreign_key_check`、按表 `COPY`、恢复自增序列、逐表行数核对、任一步失败回滚整个目标 schema。

---

## 5. 实测收益

### 5.1 评论批量导入（`importReviewDocuments`，1000 条）

同机、同库、同一事务内对比：

| 写法 | 1000 条耗时 |
| --- | ---: |
| 逐行 `SELECT` + `INSERT`（旧） | 892.9 ms |
| 批量探测 + 批量 upsert（新） | **178.3 ms** |
| 提升 | **5.0x** |

（200 条时新写法 61 ms。）

### 5.2 全路由延迟

179 条路由总计 6.4 s，均值 ≈ 36 ms。最慢：

| ms | 路由 |
| ---: | --- |
| 542 | `GET /api/dashboard/summary` |
| 350 | `GET /api/reports/daily.xlsx`（111 KB xlsx） |
| 216 | `POST /api/reports/daily/generate` |
| 152 | `GET /api/products/:id/operations` |
| 131 | `POST /api/rules/run` |

`/api/dashboard/summary` 是唯一 > 400 ms 的端点（首轮冷启动），已在 [POSTGRES_SQL_AUDIT.md](POSTGRES_SQL_AUDIT.md) 里单独给了执行计划分析。加上 §2.4 的索引与 §2.3 的改写后，同一探针复跑该端点降到 **122 ms**。

### 5.3 测试与构建

```bash
npm run test:unit          # 326 文件 / 2303 用例，退出码 0
npx tsc --noEmit           # apps/api
npx tsc -p tsconfig.scripts.json --noEmit   # scripts（含 schema 漂移闸门）
npm --workspace @amazon-monitor/api run build
```

---

## 6. 仍然可以继续做的事（已知、有界、不阻塞）

1. **非 sargable 谓词（剩余部分）**：`whereMarketplace` 的 `LOWER(REPLACE(col,'www.',''))` 已由 §2.4 的三条表达式索引覆盖；其余 53 处告警（`COALESCE(col,x)` 参与谓词、`substr(start_time,1,10)` 范围条件、`LOWER(col) LIKE '%…%'` OR 链等）多数已被 `org_id + date` 索引把候选集压到几百行，属残余过滤。要彻底消除需要 `pg_trgm` 扩展或列级物化列，那是部署层面的决定，见审计文档的"已实现/已推迟"状态表。
2. **`SELECT *` 184 处**：PG 上会把宽表所有列搬到 JS 层再映射。读路径已经在上轮性能优化里裁过一批响应字段，剩下的是 store 内部映射需要，按需再收。
3. **`ensureColumn` / `runStoreMigrationOnce` 现在两库通用**，但 PG 启动路径并不调用它们；保留是为了让共享代码不再藏方言陷阱，而不是让 PG 也跑一遍 SQLite 的启动维护。
4. **审计里最高优先级的两条读数还留着**：`GET /api/products` 单页仍发 251 条语句（274 ms），`/api/data-quality/coverage` 的 3 段 `UNION ALL` CTE 一次请求跑 3 遍（807 ms 冷）。这两条要在下一轮做读路径重构（批量取子查询），不是方言问题。
5. **桌面版（SQLite）**：已停止维护，代码保留可用。它的 DDL/备份/PRAGMA 全部被方言闸门标记为 `sqlite-confined`，不会流到 PG。

---

## 7. 复现环境

本轮所有 PG 相关数字在一个**真实的 PostgreSQL 19.0**（Windows x64，`127.0.0.1:55432`，库 `amazon_monitor`）上采集；生产目标是 PostgreSQL 16+。启动方式二选一：

```bash
# A. Docker Compose（仓库已内置 postgres 服务）
POSTGRES_PASSWORD=… docker compose up -d postgres

# B. 任意可达的 PG，配合环境变量
export DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/amazon_monitor
export DATABASE_SCHEMA=amazon_monitor
```

SQLite 侧不用改：单元测试继续用 `:memory:` 库，`npm run test:unit` 不受本轮改动影响。
