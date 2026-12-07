# 全项目代码审查报告（2026-12-05）

本轮目标：对项目做一次**完整**的代码审查，找出「有问题的地方」并修复。

审查分为四条并行线（Store 层 / API 路由层 / 前端 / 安全与采集）+ lead 自查（未分配区域：`apps/desktop`、`apps/agent`、`apps/api/src/reports/**`、跨域不变量），
配合仓库已有的闸门与一个新增的端到端探针做验证。分报告见 [`docs/code-review/`](docs/code-review/)。

> 环境说明：审查期间 `AGENTS.md` 被并行的 Postgres 迁移进程更新为「**PostgreSQL 16+ 为服务端主库，node:sqlite 仅桌面版**」，`scripts/verify-postgres-*.{mjs,ts}` 两道新闸门同时落地。本报告与所有修复都以**最新 AGENTS.md** 为准。

---

## 0. 结论

| 级别 | 发现 | 已修 | 只报 |
| --- | ---: | ---: | ---: |
| P0（越权 / 数据丢失 / 崩溃 / RCE） | **0** | — | — |
| P1（明确 bug / 契约不一致 / 静默停摆） | **12** | **11** | 1 |
| P2（次要 bug / 安全加固 / 可维护性） | **26** | **2** | 24 |
| P3（风格 / 边界 / 加固建议） | **46** | 0 | 46 |

**没有任何 P0。** 以下结论都有否证过程，不是「看起来还行」：

- 写端点 **128 个全部**经过能力校验；`/:id` 类端点逐条核对 **未发现跨租户读写**（IDOR）。
- 严格主机白名单（用户输入侧）**不可绕过**：30+ 条 SSRF 攻击输入（域名伪装、userinfo、IDN/punycode、非 http(s) 协议、内网地址、NUL 字符）全部拦截。
- 前端 24 个资源创建点（ECharts / ResizeObserver / setInterval / addEventListener）**全部有对应清理**，0 真实泄漏。
- 全仓 **0 个 `any`、0 个 `@ts-ignore`、0 处 `v-html`/`innerHTML`**；187 个异步路由全部 `asyncHandler` 包裹。
- 端到端（真实 PostgreSQL）：**179 条路由全通，0 失败**。

---

## 1. 审查方法与证据链

| 手段 | 覆盖 | 结果 |
| --- | --- | --- |
| 四线并行人工审查 | 约 1,050 个源文件（api store/routes/amazon/services、web、shared） | 见 §2/§3 |
| 全仓静态扫描（lead） | `any` / `@ts-ignore` / `v-html` / silent catch / TODO / SQL 插值 266 处 | 见 §5 |
| 授权矩阵（review-routes） | 294 条路由 × 6 角色 × 写/读 | 见 §2.2 |
| SSRF 攻击输入表（review-security） | 30+ 恶意/边界输入 | 全部符合预期 |
| 泄漏/竞态证据表（review-web） | 24 个创建点、17 条加载链路 | 见 §2.3 |
| `npm run verify:db:postgres-sql` | 390 文件 / 1,099 条 SQL | errors 0；warnings 57→**53**；循环内 prepare 11→**7** |
| `npm run verify:db:postgres-schema` | 87 表全列比对 | **0 错误**（3 条索引/约束警告） |
| `npm run verify:openapi-routes` / `test:openapi-routes` | 299 个 OpenAPI 操作 | 0 缺失 / 0 未登记 / 0 重复 |
| **`scripts/verify-postgres-routes.mjs`（端到端）** | 真实 Express + 真实 PG，179 条路由 | **179 passed / 0 failed**，42/42 种子数据 |
| 全量单测 | 五个工作区 | **326 文件 / 2,303 用例全绿** |
| 类型检查 | api `tsc` / web `vue-tsc` / scripts `tsc` | 全部 exit 0 |

---

## 2. 已修（13 项）

### 2.1 P1 —— 竞品「历史最佳排名」永久为空（Store）

`store/competitor-store.ts` 的关键词采集 upsert 用
`best_rank = CASE WHEN pool.best_rank IS NULL OR excluded.best_rank IS NULL THEN NULL WHEN pool.best_rank < excluded.best_rank THEN pool.best_rank ELSE excluded.best_rank END`。

库里 `best_rank` 为 NULL 的行（手动添加的竞品、迁移遗留行）第一次被关键词采集命中时，**新观测到的排名会被写成 NULL**，此后再也补不上。同表由类目采集写的那份 upsert 用的是正确三分支语义（任一侧 NULL 保留非空侧），**两条写入路径契约不一致，可证是 bug**。

影响：竞品「历史最佳排名」长期为空；`competitor-history-service` 的 `bestKeywordRank` 回退到该字段时前端显示 `-`。表现为「同样的动作，走类目能填上、走关键词填不上」。
修复：改为三分支（任一侧 NULL 保留非空侧，否则取 min）。回归测试 `competitor-store.test.ts` 先红（`bestRank: null ≠ 7`）后绿。

### 2.2 P1 —— 别名路由缺能力映射，manager 被 403（Routes）

`business-request-authorization.ts` 只把 `/api/insight-events` 前缀映射到 `manage_workflow`，而同一 handler 还注册在别名前缀上：

| 别名端点 | 正式路径 | 修复前 | 修复后 |
| --- | --- | --- | --- |
| `POST /api/events/:id/acknowledge` | `/api/insight-events/...` | manager / ads_operator / product_researcher **403** | 与正式路径一致 |
| `POST /api/events/:id/ignore` | 同上 | 同上 | 同上 |
| `POST /api/events/:id/convert-to-task` | 同上 | 同上 | 同上 |
| `GET /api/category-products/:asin/open` | `/api/competitors/:asin/open` | manager 403（同语义的竞品动作可以） | 与正式路径一致 |

修复只把别名前缀并入**对应能力分支**，未改末尾兜底、未放宽任何能力。新增「别名 ↔ 正式路径权限等价」参数化测试（3 action × 7 role × 2 前缀 = 42 断言），以后新增别名漏映射会直接测红。红→绿证据：移除修复 → `11 failed / 22 passed`（全为 `expected 404, got 403`）。

### 2.3 P1 —— 前端切日期/切筛选时旧响应覆盖新状态（Web，6 处）

| # | 位置 | 用户可见影响 |
| --- | --- | --- |
| 1 | `stores/competitor.ts#loadCompetitors` | 快速切文件夹/来源/层级：旧响应覆盖新列表（选「文件夹 B」显示文件夹 A 的行）；更糟的是把 15 s TTL 缓存写成「新筛选 → 旧数据」，切回去 15 s 内还是错的 |
| 2 | `stores/{products,inventory,profit,listingHealth,ads}.ts` 5 个 store | 切日期/筛选时后到的旧响应覆盖新状态（面板显示上一天的数据），旧请求 `finally` 还提前关 loading，骨架屏提前消失 |
| 3 | `stores/category.ts#loadCategoryDiff` | 成功路径有校验、**catch 路径没有**：过期请求失败会把已渲染的新 diff 清成 `null` 并弹错误 |
| 4 | `stores/category.ts#loadCategories/loadCategoryDetail` | 类目页每次切日期是 2+7 条请求的串链，完全无守卫；`categoryDataDate` 会指向旧日期 |
| 5 | 5 个 api 模块写操作 **不清 8 s GET 缓存** | 「打开设置弹窗 → 直接保存」：刚保存的设置/刚建的产品最长 8 s 不在列表里（读到写前快照） |
| 6 | `RulesView.vue` 条件编辑器 `:key="index"` | 删中间行导致后续行复用被删行的组件实例，编辑框与行数据错位 |

修复：抽 `utils/latest-response.ts`（序号守卫，与 `reviewVoc`/`reviewDocuments` 既有 token 模式统一）用于 5 个 store + 类目列表/详情/对比；竞品池改用「发请求时捕获的筛选」写缓存；写操作按 `api-promotions.ts` 的 `write()` 写法清 `clearRequestCache`；条件编辑器改用稳定 id（抽 `utils/condition-drafts.ts`）。
反向验证：把竞品池守卫临时注掉，`stores/competitor-race.test.ts` 确实失败（`expected [B0FOLDER1] to equal [B0FOLDER2]`），证明是真回归测试。

### 2.4 P1 —— worker 心跳无错误边界，PG 抖动会让队列静默停摆（采集）

`worker.ts` 的 `setInterval` 心跳里 `renewJobLeases`（同函数的 `recordWorkerHeartbeat` 有 try/catch，唯独它没有）没有错误边界。服务端已是 PG 同步 shim，连接抖动即抛 → 未捕获异常杀 worker 进程；启动时那一次调用抛错会让 `startWorker` reject 而 `activeWorker` 已置位 → **API 起来了但没有任何 lane 领任务**（队列静默停摆，无人告警）。
修复：加错误边界 + 记录；启动路径失败不再留下脏状态。红→绿：把 catch 改回 `throw` → 1 failed。

### 2.5 P1 —— 采集器导航 sink 不再信任存储行里的 URL（安全）

`amazon/urls.ts#buildBestSellerPageUrl` 把存储行的 `categoryUrl` 直接交给 Playwright，只有 route 层做了 `assertAmazonUrl`。任何绕过路由的写入（agent 工具、数据导入、恢复备份、手改行）都能让采集浏览器加载任意 origin（云元数据 `169.254.169.254`、内网 `127.0.0.1`）。
修复：在 URL 构造点加 `assertAmazonNavigationUrl`（显式 **22 个 storefront × `www.`/`m.`/`smile.`** 清单，而非正则 —— 正则方案会误放行第三方可注册的 `amazon.com.net` / `amazon.com.io`）；风险侧的 `isAllowedAmazonHost`/`assertAmazonUrl` **语义一字未改**，9 个真实市场 + 登录跳转 `/ap/signin` + 13 个未支持市场全部可导航。Store 层同步补了最后一道防线（见 §2.6）。

### 2.6 P2（已修）—— 存储层缺 Amazon 域名校验 + 队列修剪写法

| 项 | 修复 |
| --- | --- |
| `store/validation.ts#validateCategoryInput` 只校验 `new URL()` 能解析 | 补 `assertAmazonNavigationUrl`（覆盖 create/update），云元数据/任意外域不再能落库为采集导航目标 |
| `competitor-store.upsertManual` 用未校验 `marketplace` 拼 `latest_product_url` | 改为 `isAmazonOwnedHost \|\| isAllowedAmazonMarketplace` 才放行 |
| `runtime-pruner.ts` ×3、`action-insight-migrations.ts` ×1：`id NOT IN (SELECT …)` | 改 `NOT EXISTS`。`NOT IN` 在子查询列可空时因三值逻辑会**静默一行都不删**（修剪器失效、队列/日志无限增长），且两个引擎都无法规划成 anti-join。闸门警告 57 → 53，`NOT IN` 4 条清零 |

---

## 3. 只报不改（需要决策，共 24 条 P2）

| 域 | 条目 | 为什么不动 |
| --- | --- | --- |
| Routes | 48 个写端点只有 `admin \|\| operator` 兜底，其中 31 个 `/api/agent*` `/api/agent-os*` 写端点应属 `manage_workflow`（manager 能读不能写） | 放宽写权限是产品/安全决策 |
| Routes | `POST /api/users` 中间件只给 operator，靠 handler 一行 `requireRole("admin")` 兜；`manage_users` 能力声明了但零引用 | 需要先定「用户管理」能力矩阵 |
| Routes | 6 份重复的 `sessionOrganizationId()` 带 `?? 1` fail-open（生产不可达，`NODE_ENV=test` 时匿名请求会落 org 1） | 需要统一身份中间件，跨范围 |
| Store | `deleteKeyword` 的竞品池清理 `EXISTS` 分支**恒为假**（同事务里先删了快照行）→ 删关键词后残留竞品池行 | 两种改法用户可见行为不同（是否连带删除其它关键词也跟踪的竞品），需产品定语义 |
| Store | 写路径 `orgId = 1` 默认值（多租户部署下漏传会**静默写进组织 1**，没有任何测试会红） | 改成必填会破坏所有 pipeline/worker 调用点，需单独立项 |
| Store | `db.ts` + `queue-schema.ts` 每次启动 `DROP INDEX` + 全表去重重建队列唯一索引 | 启动性能优化，非正确性问题；应照 `operational-scope-migrations` 的做法先比索引形态 |
| Store | `insertRowsInBatches` 的 PG null-key 分支、`withTransaction` 类型上允许 async 回调、`listProducts` 每行 3 次子查询 | 需针对性性能验证 |
| Web | `stores/reports.ts#loadWorkspace` 8 路 `Promise.all`：任一失败整页报错，已取到的 3 份主数据全丢弃 | 治本要定义「哪些可降级」，属行为改动 |
| Web | `useAppController.loading` 聚合漏 `tasksLoading`/`sopsLoading`（任务/SOP 页刷新按钮不禁用） | 一行修复但会影响 topbar 状态语义，建议下轮带 UI 验收再做 |
| Web | 6 处可点击 `tr/td/article` 无键盘可达；4 个自定义抽屉无 `role="dialog"`/aria-modal/Escape | 可访问性改造，需要设计确认焦点行为 |
| Web | `openProductActivityCalendar` 失败静默（unhandled rejection）；金额硬编码 `$`（非 US 市场符号错） | 需要 i18n/货币策略 |
| Security | Feishu webhook token 二次落库到 `notification_send_logs.target`（能读日志即拿到 webhook 密钥） | 需要改表结构 + 加密存储 |
| Security | `server.ts` 无 `trust proxy` + 限速按 socket IP → 反代后面 10 次登录失败即全站锁死（DoS） | 需要部署拓扑决策 |
| Security | 代理池耗尽后静默直连（把服务器真实 IP 暴露给 Amazon）；Markdown 报告未转义采集标题；PG 下 pipeline 事务过大；多进程 heartbeat 重复上报 | 均需产品/部署语义 |
| Lead | `apps/web/src/composables/useCompetitorActions.ts` 是**死代码**（全仓库零 import，`useCompetitors.ts` 直接走 store） | 建议删除或接线，但删除属产品决策 |
| Lead | `apps/desktop` `parseExportRequest` 未过滤控制字符/尾点空格/Windows 保留设备名（仅作保存对话框默认名，影响外观）；`retryAgentConnectionSync` 20×500 ms 无取消；`parseModelConnectionInput` 不校验 `baseUrl` scheme | 本地信任边界，风险低 |
| Lead | `reports/report-pdf.ts` 每次 PDF 请求都 `chromium.launch()` 一次（1–2 s + 内存） | 应复用/池化浏览器，但需评估与采集浏览器隔离 |
| Lead | `npm start` / `collect` / `worker` 现在必须提供 `DATABASE_URL`/`PGDATABASE`（否则 `openServiceStore` 抛错），`.env.example` 有说明但 README 未同步 | 文档跟进项 |

---

## 4. 自查（lead，未被四条线覆盖的区域）

| 区域 | 结论 |
| --- | --- |
| `apps/desktop` 安全姿态 | **良好**：`contextIsolation: true` / `nodeIntegration: false` / `sandbox: true` + `app.enableSandbox()`；权限请求一律拒绝；IPC 用 `isTrustedRendererUrl` 校验 sender；`will-navigate` 有白名单；`shell.openExternal` 仅 http(s)；OAuth URL 只允许 `chatgpt.com`/`auth.openai.com`；密钥走 `safeStorage`；日志有 `redactLogMessage` |
| `apps/api/src/reports/report-pdf.ts` | **无 XSS**：所有插值先 `escapeHtml` 再做 markdown 变换（代码块/表格/标题都覆盖）。性能问题见 §3 |
| 业务日期/时区 | 正确：`isoDate()` 用 `Intl.DateTimeFormat(..., { timeZone: "Asia/Shanghai" })`，不依赖进程时区，无跨日偏移 |
| 动态表名/列名 SQL 插值 | `agent-os/intelligence-store.ts` 的 `${table}`/`${field}` 由**字面量联合类型**收口，调用方均为内部代码，无用户输入路径；建议未来加运行时白名单（P3） |
| SQL 插值全量审计 | 新增 `scripts/review/sql-interpolation-audit.mjs`：**269 处** `prepare/exec` 带插值，逐类分类后**未发现用户输入拼进 SQL** 的路径（动态表名/列名均来自字面量联合类型或 builder 片段） |
| 全仓卫生 | 0 `any`、0 `@ts-ignore`、0 `v-html`/`innerHTML`、echo 型 TODO/FIXME 为 0（全部 `TODO` 命中是洞察事件状态枚举） |

---

## 5. 本轮改动文件

**API**
`store/competitor-store.ts`、`store/competitor-store.test.ts`、`store/validation.ts`、`store/validation.test.ts`(新)、`store/runtime-pruner.ts`、`store/action-insight-migrations.ts`、
`business-request-authorization.ts`、`business-request-authorization.test.ts`、`routes/route-alias-authorization.test.ts`(新)、
`amazon/urls.ts`、`amazon/urls.test.ts`(新)、`worker.ts`、`worker.test.ts`

**packages/shared**
`amazon-url.ts`（+`isAmazonOwnedHost`/`assertAmazonNavigationUrl`/22 storefront 清单，原导出语义不变）、`amazon-url.test.ts`（+177 用例）、`index.ts`

**apps/web**
`stores/{competitor,category,products,inventory,profit,listingHealth,ads}.ts`、`api-{products,profit,inventory,listing-health,ads}.ts`、`components/RulesView.vue`、
`utils/latest-response.ts`(新)、`utils/condition-drafts.ts`(新) + 7 个新测试文件

**文档 / 工具**
`docs/code-review/{store,routes,web,security}.md`、本报告、`scripts/review/sql-interpolation-audit.mjs`

> 未提交、未 revert、未 stash；生产库 `data/amazon-monitor.sqlite` 未被触碰；基准与探针都在临时库/一次性 schema 中运行。

---

## 6. 验证证据（最终一次，全部在本轮改动完成后执行）

| 命令 | 结果 |
| --- | --- |
| `npm run build:shared` | 通过 |
| `cd apps/api && npx tsc --noEmit` | **exit 0** |
| `cd apps/web && npx vue-tsc --noEmit` | **exit 0** |
| `npx tsc -p tsconfig.scripts.json` | **exit 0** |
| `npm run test:unit` | **326 文件 / 2,303 用例全绿**（shared 32/414、agent 24/131、api 173/1258、web 92/458、desktop 5/42） |
| `npm run verify:web-tokens` | hardcoded colours **0** |
| `npm run verify:openapi-routes` | 299 个操作，missing **0** / undocumented **0** / duplicate **0** |
| `npm run test:openapi-routes` | 4/4 |
| `npm run verify:db:postgres-sql` | errors **0**，warnings **53**，循环内 prepare **7**（均已评估） |
| `npm run verify:db:postgres-schema` | 87/87 表，**0** 列/表错误，3 条索引警告 |
| `npm --workspace @amazon-monitor/api run build` | 通过 |
| `node scripts/verify-postgres-routes.mjs` | **179 条路由全通（0 失败，0 资源缺失）**，42/42 种子数据；跳过 3 条（SSE/PDF 有副作用，按设计） |

单测规模：基线 316 文件 / 2,051 用例 → 现在 **326 / 2,303**（+10 文件 / +252 用例，其中 177 条是 SSRF 攻击矩阵）。

---

## 7. 建议的下一轮（按 ROI）

1. **写路径 `orgId` 必填**（多租户静默串租户，目前无测试会红）+ 6 处 `?? 1` fail-open 收敛成一个身份中间件。
2. **PG `run()` 的 `RETURNING id` 语义**：`ON CONFLICT DO NOTHING` + `Number(lastInsertRowid)` 在 PG 上会拿到 0（store 组列为最高风险项），建议加一组「插入被冲突吞掉」的契约测试。
3. **31 个 Agent 写端点的能力映射** + `manage_users` 落地（需要先定矩阵）。
4. **`deleteKeyword` 的竞品池语义**定为「清池」还是「保留其它关键词共见的竞品」，然后补测试。
5. **可访问性**：4 个抽屉的 Escape/焦点 + 6 处可点击行的键盘可达；`loading` 聚合补 `tasksLoading`/`sopsLoading`。
6. **运维向**：`trust proxy` + 登录限速粒度、Feishu token 加密落库、PDF 渲染器复用浏览器。

---

## 8. P2 推进（同日第二轮）

按 §7 的优先级把 P2 全部推进了一遍：三条并行线（Store / API+安全+运维 / 前端）+ lead 收尾。**P0/P1 之外本轮共关闭 30 项 P2**（22 项修复 + 8 项评估后明确不改并给出理由）。

### 8.1 批次 A —— Store 域（6/6 完成）

| 项 | 问题 | 处理 |
| --- | --- | --- |
| A1 | `lastInsertRowid` 两引擎语义不一致：SQLite 在 `INSERT … ON CONFLICT DO NOTHING` 被吞时返回**上一次插入的陈旧 rowid**（实测指向另一行），PG shim 返回 0 | 新增 `store/sqlite-store-database.ts` 薄适配层（`prepare/exec/close/dialect` 1:1 转发，只在 `changes === 0` 时把 rowid 归 0），由 `createStore()` 统一构造；`agent-store.createAgentRunOnce`、`task-store.linkEventToTask` 改 `DO NOTHING … RETURNING *`。**40 处 `lastInsertRowid` 全表审计：37 个使用点 0 处危险**（34 普通 INSERT、1 catch 回读、2 已改） |
| A2 | `listProducts` 每行 3–6 次子查询（PG 上每行一次往返） | 整页批量：新增 `getSpApiProductEvidenceForProducts` + `listSpApiProductSalesMetricsForProducts`，**整页固定 6 条语句**（1 行与 5 行同样） |
| A3 | `mapCompetitor` 兜底 URL 硬编码 `https://www.amazon.com/dp/…` | 按 `marketplace` 走 `normalizeAmazonMarketplaceHost`；`amazon.com`/`www.amazon.com`/`US` 输出**逐字节不变**，脏值回落美国站 |
| A4 | `clampLimit(0)` 语义分散（3 种落地）；`bsr-store` 的 `limit=0` 会静默丢掉 offset | 契约写进 `sql-utils.ts` 注释（13 处不限制 / 6 处沿用默认 / 43 处直绑）；修 `listBsrRankChanges` 的 offset/负数矛盾 |
| A5 | `db.ts` 里 `ensureColumn` 两段重复；`resetQueue` 零调用 | 删 42 行重复调用（保留 createTables 之后才出现的列）；`types.ts` 签名 + 实现一起删 |
| A6 | 每次启动 `DROP INDEX` + 全表去重 + 重建队列唯一索引 | `ensureQueueDedupIndex()` 先比形态（`index_list` unique/partial + `index_info` 列序 + `sqlite_master` 谓词），达标跳过；仅 SQLite 启动路径，与 PG 静态索引无交集 |

### 8.2 批次 B —— 路由授权 / 安全 / 运维（8/8 完成）

| 项 | 问题 | 处理 |
| --- | --- | --- |
| B1 | 48 个写端点落在末尾 `admin \|\| operator` 偶然兜底，新端点会**静默继承** | 逐端点显式规则表（11 个业务域）+ 兜底改「默认拒绝 + 去重 warn」；**46 个端点角色集合逐字节不变**；`POST /api/users` → `manage_users`（admin-only）；新增「未登记写路由 → 403」的 fail-closed 测试（210 用例） |
| B2 | Markdown 报告直接拼采集数据的标题/品牌，`\|`、`*`、换行破坏表格与结构 | 新增 `reports/markdown-text.ts`（转义 `\\ \` * _ \|` 与控制字符），接入 daily/period/insight 生成器；PDF 的 `splitTableRow` 识别 `\\\|`、`inlineMarkdown` 先还原再 HTML 转义 |
| B3 | 通知发送日志把 Feishu webhook 全量 URL/token 明文落库 | `notifications/redact-target.ts`：脱敏为 `https://open.feishu.cn/…/hook/****cdef`（丢 query、留 host/父路径/末 4 位）；schedule 行保留完整 URL（发送仍需），5 类消费方逐条核对 |
| B4 | 代理池耗尽后静默直连（暴露服务器真实 IP）且无日志 | 耗尽才 warn（首次必打 + 5 分钟限频）、区分「本来没配代理」；`GET /api/collectors/browser-pool` 追加 8 字段 `proxy` 诊断，行为不变 |
| B5 | PDF 渲染每次请求 `chromium.launch()`（1–2 s + 一个浏览器进程） | `createReportPdfRenderer(launcher)` 懒加载单例 browser + 复用 page + 串行化 + 失败自愈；`process.once("exit")` 自动关闭并导出 `closeSharedReportBrowser()`；与采集浏览器完全隔离 |
| B6 | 反代后限速按 socket IP，10 次失败即全站锁死；且没有 `trust proxy` | `TRUST_PROXY` opt-in（默认关闭 = 现状；`true/on/yes`→1 跳、`1..10`→N 跳、非法值启动即抛）；`.env.example` 与 `ALLOWED_ENV_KEYS` 同步登记（否则 `.env` 里的键会被静默丢弃） |
| B7 | — | 只报告：`GET /api/users` 仍只要登录；shared 的 Markdown 报告未转义（见 §9） |
| B8 | 6 份重复 `sessionOrganizationId()` 带 `?? 1` fail-open（`NODE_ENV=test` 下匿名请求落 org 1） | `routes/session-scope.ts` 一份实现（无 session → 401），**43 处** org 取用改共享；`routes/reports.ts` 与 competitors 的重复 helper 一并并入。**顺带暴露并修正 2 个「无鉴权靠 org 1 假通过」的测试**（`notification.test.ts`、`brand-playbooks.test.ts`） |

**B1 的可见行为变化（其余均不变）**

| 端点/场景 | 旧 | 新 |
| --- | --- | --- |
| `POST /api/users` | 中间件放行 admin+operator，靠 handler 一行 `requireRole` 兜 | 中间件即 `manage_users`（admin），handler 保留第二道闸 |
| 任何**未登记**写路由 | 静默 admin+operator | 全角色拒绝 + warn（新增路由漏登记会让测试红） |
| 匿名访问组织级 GET（categories / bsr / notifications / alerts / collect/freshness…） | 200 且读到 org 1 数据 | **401**（B8 的目的） |

### 8.3 批次 C —— 前端（6 修 + 1 部分 + 1 清理）

| 项 | 问题 | 处理 |
| --- | --- | --- |
| C1 | `loading` 聚合漏 `tasksLoading`/`sopsLoading` | 新增 `composables/useViewLoading.ts`（22 个视图位 + `collecting`，新增 tab 不补位会类型失败），删掉手写 `\|\|` 链。任务/SOP 页加载期间 topbar 刷新/采集按钮禁用（与其余 20 个视图一致，两页另有页内刷新） |
| C2 | 打开产品活动日历失败时 unhandled rejection | 加 `try/catch` 走既有 `setError`；`setError` 改必填参数强制调用方处理 |
| C3 | 切报告周期 / 切 TopSummary 筛选无序号守卫 | 新增 `composables/useReportPeriodSwitch.ts` + `reports.ts` 响应序号 + `insightEvents.loadTopSummary` 序号；**反向验证：去掉守卫后 5 条用例 4 条失败** |
| C4 | 登录无 in-flight 锁（靠 `session.loading` 兜） | `useAuthGuard` 加 `submitting` 锁，`AuthModal :loading = session.loading \|\| authSubmitting` |
| C5 | 4 个抽屉无 dialog 语义/Escape；6 处可点击行不可键盘操作 | 新增 `composables/useDialogA11y.ts`：`role="dialog"`/`aria-modal`/Escape/焦点进出（触发器消失回退 body）；6 处行补 `tabindex` + Enter/Space（`tr/td` 不改 role 以保表格语义，`article` 加 `role="button"`）；22 条测试 |
| C6 | 金额硬编码 `$` | 部分修：`PromotionsView`、`ProductDetailDrawer` 按 marketplace 格式化；`AdsView`/`TaskDetailDrawer`/action-center 缺 currency 字段 → 列为需后端补 |
| C7 | `AppTopbar`/`useToast` 的 `setTimeout`、`useAppViewEffects` 防抖未清理 | 句柄化 + `onUnmounted`/scope dispose 清理；vueuse 14 的 `useDebounceFn` 无 `cancel` → 新增 `utils/debounced-callback.ts` |
| C8 | `composables/useCompetitorActions.ts` 是死代码（全仓零 import） | lead 决策**删除**（git 可恢复）；真实链路是 `useCompetitors → stores/competitor.ts` |

### 8.4 lead 收尾

- **`apps/desktop` 加固**：抽出 `ipc-payloads.ts`（可单测）——导出文件名净化补控制字符/尾点空格/Windows 保留设备名（`CON`/`COM1`…）、模型 `baseUrl` 只接受 http(s) 且拒绝内嵌凭据、OAuth 域名白名单不变；抽出 `agent-connection-retry.ts`（可取消，`before-quit` 时停止 20×500 ms 轮询，不再拖住进程退出）；去掉 `mainWindow!` 非空断言。+17 用例。
- **README**：`npm start` 段落补 PostgreSQL 前置条件与三道 PG 闸门用法（原文仍是 SQLite 时代的说明，会在缺 `DATABASE_URL` 时直接报错退出）。
- **`.env.example`**：登记 `TRUST_PROXY`（含「本机直连不要开启」的警告），并同步 `ALLOWED_ENV_KEYS`——否则 `.env` 里写这个键会被 `loadEnv()` 静默丢弃（被 env 白名单测试抓到）。

### 8.5 事故记录：一次批量改写破坏了 6 个路由文件（已恢复）

- **22:17:16** 一个小组用 PowerShell `Get-Content`（返回行数组）+ `Set-Content -NoNewline` 批量改 6 个 `routes/*.ts`：**换行被吃掉**（整文件变 1 行）+ **ANSI 重编码**（中文注释损坏）。合并成单行后 `//` 行注释把后面的代码吞进注释 → 4 个文件语法错误、52 个测试文件 transform 失败。
- **恢复**：6 个文件先 `git checkout HEAD --` 恢复语法；对 3 个含他人未提交改动的文件，用**破坏前 21:16 的编译产物 `apps/api/dist/routes/*.js` 作 oracle** 逐项重放（`categories.ts` 的批量 `pushJobs`、`competitors.ts` 的列投影三态逻辑）；`insights/operations/notifications/brand-playbooks` 核对为 HEAD 即正确。
- **校验**：token 级比对只剩 esbuild-vs-tsc 产物差异（`void`/`undefined`、数字分隔符、导出形态），无逻辑差异；`tsc` exit 0；恢复后 API 全量 184 文件 / 1525 用例绿。
- **纪律（已对全组生效）**：禁止用 shell 批量改写源码（`Get-Content`+`Set-Content`、正则整文件替换、格式化工具）；只允许逐处 `edit`/`write`；每步后 `git diff --stat` 检查行数、`git diff --check` 检查空白。

### 8.6 P2 剩余（评估后不改或需决策）

| 项 | 结论 |
| --- | --- |
| 31 个 Agent/Agent-OS 写端点仍是 admin\|operator（未放宽到 `manage_workflow`） | **刻意不改**：其中包含 `actions/:id/approve|execute` 等特权动作，放宽到 manager/ads_operator/product_researcher 属于产品安全决策。现在策略已显式化 + 角色集合被 210 条测试冻结，改动只需改一处表 |
| `GET /api/users` 仍只要登录 | 需产品定「谁能看用户列表」；报告给了两种改法与前端依赖提醒 |
| shared 的 Markdown 报告未转义 | 只用于列表项（`\|` 不破坏结构），改动会变更已被 shared 测试锁定的报告文本 → 留待需要时做 |
| `useCompetitorActions.ts` | 已删除（死代码，零引用） |
| `ProductHealthSnapshot:198` 丢单位、`categoryDailyBriefing.formatPriceDelta` 签名 | 下轮（需同时改调用方） |
| 抽屉焦点陷阱 + `aria-modal` 的 inert 语义 | 需先引入 `@vue/test-utils` + `jsdom`（基础设施任务，package.json 需审批） |
| C6 的 `AdsView`/`TaskDetailDrawer`/action-center 货币 | 需后端在 `AdDailyMetric`/`InsightEvent` 补 `marketplace`/`currency` 字段 |

### 8.7 P2 轮验证（最终一次，全部在恢复后的代码上执行）

| 检查 | 结果 |
| --- | --- |
| `npm run test:unit`（5 工作区串行） | **349 文件 / 2,639 用例全绿**（shared 32/414、agent 24/131、api **184/1525**、web **102/510**、desktop **7/59**） |
| `cd apps/api && npx tsc --noEmit` | exit 0 |
| `cd apps/web && npx vue-tsc --noEmit` | exit 0 |
| `cd apps/desktop && npx tsc --noEmit` | exit 0 |
| `npx tsc -p tsconfig.scripts.json` | exit 0 |
| `npm run verify:web-tokens` | 硬编码色值 **0** |
| `npm run verify:openapi-routes` | 299 操作，missing **0** / undocumented **0** / duplicate **0** |
| `npm run test:openapi-routes` | 4/4 |
| `npm run verify:db:postgres-sql` | errors **0**，warnings 54，循环内 prepare **7**（已逐条评估） |

**未验证项（必须说明）**：`verify:db:postgres-schema` / `verify:db:postgres` / `verify:db:postgres-routes` 需要可达的 PostgreSQL；本轮期间 `127.0.0.1:55432` 的验证实例已停止、本机也没有 PG 可执行文件，**这三项本轮未复跑**。PG 端到端证据仍是本轮开始前的那次 `179/179 路由通过`（代码此后只增加了 §8.1–8.3 的改动，且 `verify:db:postgres-sql` 的 errors 保持 0）。建议在 CI（有 PG service 的环境）上复跑这三项后再合并。
