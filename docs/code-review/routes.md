# Code Review B — API 路由层（授权 / 校验 / 错误语义 / 契约 / 路由顺序）

- 审查对象：`apps/api/src/routes/**`（34 个非测试文件，约 12000 行）+ `apps/api/src/server.ts` + `apps/api/src/business-request-authorization.ts`
- 审查日期：2026-12-05
- 审查方式：静态通读 + 用脚本枚举全部 294 条 `app.<method>(...)` 注册（含 server.ts 直接注册的 5 个 endpoint），逐条套用 `server.ts` 的 `requiresBusinessCapability()` 与 `business-request-authorization.ts` 的 `canModifyBusinessRequest()` 计算**实际可用角色**；角色集合由**直接调用真实模块**得出（脚本带自校验：标签副本与真实函数结果不一致时报警，当前一致）。所有 `/:id` 写端点逐个核对「是否把 session 的 orgId 传给 store」以及「store 是否真的用它过滤」。

## 结论摘要

| 级别 | 数量 | 状态 |
| --- | --- | --- |
| P0（越权 / 未校验写 / 崩溃） | **0** | — |
| P1（明确权限矩阵 bug） | **2**（涉及 4 个端点） | **已修 + 红→绿回归测试** |
| P2（需产品决策 / 防御纵深） | 3 | 只报不改 |
| P3（一致性、健壮性、可维护性） | 14 | 只报不改 |

**没有发现 P0，理由（逐项验证过，不是没看）**：

1. 写端点全部经 `canModifyBusinessRequest()`：非 GET/HEAD/OPTIONS 一律要求能力校验，`viewer` / `developer`（零能力）无法写任何业务数据。
2. 所有 `/:id` 写端点要么把 `ctx.organization.id` 传给 store，要么读回行对象后**自己比对 `row.orgId !== ctx.organization.id`**（`getProduct` / `getTask` / `getProductDetail` / `getProductListingHealth` / `getSop` / `getPromotionPlan` / `getDataSource` / `getCommerceStore` 等）；随机抽查 store 侧的 `getProfitPlan` / `getInventoryPlan` / `listProfitPlans` 确实用 `whereEq("p.org_id", filter.orgId)` 过滤，路由传的 orgId 没有落空。
3. 没有任何路由把**未校验的 `request.body` 整体**透传给 store 写方法：全部经 `validateBody(zodSchema, ...)`（`store.updateDataSource(id, {...data})` / `updatePromotionPlan(id, data)` / `updateProduct(id, data)` / `updateSop(id, data)` / `updateCommerceStore(id, data)` 的 `data` 均为 zod 输出）。
4. 没有「固定路径被参数路径挡住」的死路由，也没有同 `method+path` 重复注册（`npm run verify:openapi-routes` 的 `duplicateRoutes: []` 与独立扫描结果一致）。

---

# 一、授权覆盖矩阵（核心交付物）

## 1.1 判定规则（唯一实现：`server.ts:375-385` + `business-request-authorization.ts:33-108`）

```
全局中间件（每一条 /api/* 请求）
├─ 白名单（无需登录）：/api/health、/api/ready、非 /api/ 路径、
│                     /api/openapi.json + /api-docs（非生产或 EXPOSE_API_DOCS）、
│                     /api/auth/login、/api/auth/register-first-user
├─ 无 session → 401（仅 NODE_ENV==="test" 例外放行全部 /api/*）
└─ 有 session：
   ├─ requiresBusinessCapability() === false → 直接放行
   │   · method === "GET"：除「路径以 /open 结尾」与「报告下载 4 条」外全部放行
   │   · /api/auth/logout 放行
   └─ 否则 canModifyBusinessRequest(role) 为准，不通过 → 403
```

`requiresBusinessCapability()` 的结论：**161 个 GET 只要求登录**，只有 6 个 GET 需要能力（4 个报告下载 + 2 个 `/open` 跳转）；**128 个写端点全部需要能力**。

## 1.2 role × capability 基础表（`packages/shared/src/types-identity.ts:39-47`）

| 角色 | 能力 |
| --- | --- |
| `admin` | 全部 14 项 |
| `manager` | manage_workflow, assign_tasks, manage_competitors, view_ads, view_ads_details, manage_ads, view_profit, view_profit_details, manage_profit, manage_collection, manage_rules, manage_reports |
| `operator` | manage_workflow, manage_competitors, view_ads, view_profit, manage_collection, manage_reports |
| `ads_operator` | manage_workflow, view_ads, view_ads_details, manage_ads, manage_reports |
| `product_researcher` | manage_workflow, manage_competitors, view_profit, manage_reports |
| `viewer` / `developer` | **无**（只读兼容角色） |

注意：`manage_users` 和 `assign_tasks` 在**路由层的能力映射里从未被引用**（`manage_users` 在 `apps/api` 内零引用；`assign_tasks` 只在 `routes/tasks.ts`、`routes/ai.ts` 的 handler 内直接用 `hasBusinessCapability` 判断）。见 P2-2、P3-12。

## 1.3 各能力分支的端点分布（修复后）

| 分支 | 端点数 | 通过的角色 |
| --- | --- | --- |
| ADMIN_ONLY（`role==="admin"`） | 1 | admin |
| manage_collection | 8 | admin, manager, operator |
| manage_data_sources | 16 | admin |
| manage_profit | 1 | admin, manager |
| manage_ads | 2 | admin, manager, ads_operator |
| manage_competitors | **9** | admin, manager, operator, product_researcher |
| manage_reports | 11 | admin, manager, operator, ads_operator, product_researcher |
| manage_rules | 3 | admin, manager |
| manage_workflow | **31** | admin, manager, operator, ads_operator, product_researcher |
| ANY_AUTHENTICATED（只读型 POST） | 1 | 全部登录角色 |
| **FALLBACK（`admin\|\|operator` 兜底）** | **48** | admin, operator |
| public（登录前可访问） | 2 | — |
| session（仅需登录） | 161 | 全部登录角色 |
| **合计** | **294** | — |

修复前：manage_workflow 28、manage_competitors 8、FALLBACK 52（P1-1 / P1-2 各吃掉 3 + 1 条）。

## 1.4 写端点全表（128 条，按分支分组）

<!-- 表格由脚本枚举生成，角色列由真实 canModifyBusinessRequest() 逐角色计算 -->

#### ADMIN_ONLY（1 个写端点）

| 方法 | 路径 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- |
| POST | `/api/collectors/worker-restart` | admin | `collectors.ts:720` |

#### manage_collection（8 个写端点）

| 方法 | 路径 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- |
| POST | `/api/categories/:id/collect` | admin, manager, operator | `categories.ts:91` |
| POST | `/api/categories/collect/run` | admin, manager, operator | `categories.ts:50` |
| POST | `/api/collect/run` | admin, manager, operator | `keywords.ts:135` |
| DELETE | `/api/collectors/detail-retries/:asin` | admin, manager, operator | `collectors.ts:241` |
| POST | `/api/collectors/run` | admin, manager, operator | `collectors.ts:176` |
| POST | `/api/collectors/screenshots/prune` | admin, manager, operator | `collectors.ts:269` |
| POST | `/api/collectors/task-logs/prune` | admin, manager, operator | `collectors.ts:602` |
| POST | `/api/data-sources/:id/sync` | admin, manager, operator | `data-sources.ts:333` |

> `POST /api/data-sources/:id/sync` 走 `manage_collection`（`collectionWritePaths` 的 `/^\/api\/data-sources\/\d+\/sync$/` 早于 `/api/data-sources` 前缀分支），因此 manager/operator 能触发 SP-API 同步，而同域的 `test-connection` / `import/*` / `credentials` 只有 admin 能用。**这是既有测试 `business-request-authorization.test.ts:10` 明确声明的行为**，不是回归，见 P3-15（仅记录，不改）。

#### manage_data_sources（16 个写端点）

| 方法 | 路径 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- |
| POST | `/api/data-sources` | admin | `data-sources.ts:174` |
| PATCH | `/api/data-sources/:id` | admin | `data-sources.ts:492` |
| POST | `/api/data-sources/:id/import/ads` | admin | `data-sources.ts:219` |
| POST | `/api/data-sources/:id/import/costs` | admin | `data-sources.ts:235` |
| POST | `/api/data-sources/:id/import/inventory` | admin | `data-sources.ts:251` |
| POST | `/api/data-sources/:id/import/products` | admin | `data-sources.ts:203` |
| PATCH | `/api/data-sources/:id/mapping-issues/:issueId` | admin | `data-sources.ts:418` |
| POST | `/api/data-sources/:id/sp-api/credentials` | admin | `data-sources.ts:267` |
| POST | `/api/data-sources/:id/test-connection` | admin | `data-sources.ts:299` |
| POST | `/api/review-documents/:id/annotations` | admin | `review-insights.ts:42` |
| POST | `/api/review-documents/import` | admin | `review-documents.ts:28` |
| POST | `/api/review-documents/index` | admin | `review-documents.ts:40` |
| POST | `/api/review-documents/rebuild-index` | admin | `review-documents.ts:66` |
| POST | `/api/review-insights/analyze` | admin | `review-insights.ts:29` |
| POST | `/api/stores` | admin | `stores.ts:52` |
| PATCH | `/api/stores/:id` | admin | `stores.ts:71` |

#### manage_profit（1 个写端点）

| 方法 | 路径 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- |
| POST | `/api/products/:id/profit-setting` | admin, manager | `profit.ts:158` |

#### manage_ads（2 个写端点）

| 方法 | 路径 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- |
| POST | `/api/ads/metrics` | admin, manager, ads_operator | `ads.ts:110` |
| POST | `/api/ai/analyze-ads` | admin, manager, ads_operator | `ai.ts:250` |

#### manage_competitors（7 个写端点 + 2 个 `/open` GET）

| 方法 | 路径 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- |
| POST | `/api/ai/analyze-competitor` | admin, manager, operator, product_researcher | `ai.ts:239` |
| PATCH | `/api/asin-watch-states/:asin` | admin, manager, operator, product_researcher | `insight-events.ts:387` |
| POST | `/api/competitors` | admin, manager, operator, product_researcher | `competitors.ts:236` |
| PATCH | `/api/competitors/:asin/key` | admin, manager, operator, product_researcher | `competitors.ts:504` |
| POST | `/api/competitors/from-category` | admin, manager, operator, product_researcher | `competitors.ts:251` |
| POST | `/api/competitors/import` | admin, manager, operator, product_researcher | `competitors.ts:234` |
| POST | `/api/competitors/import/csv` | admin, manager, operator, product_researcher | `competitors.ts:233` |

#### manage_reports（7 个写端点 + 4 个下载 GET）

| 方法 | 路径 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- |
| POST | `/api/ai/create-report` | admin, manager, operator, ads_operator, product_researcher | `ai.ts:283` |
| POST | `/api/notifications/schedules` | admin, manager, operator, ads_operator, product_researcher | `notifications.ts:18` |
| DELETE | `/api/notifications/schedules/:id` | admin, manager, operator, ads_operator, product_researcher | `notifications.ts:47` |
| PATCH | `/api/notifications/schedules/:id` | admin, manager, operator, ads_operator, product_researcher | `notifications.ts:32` |
| POST | `/api/notifications/schedules/:id/send` | admin, manager, operator, ads_operator, product_researcher | `notifications.ts:58` |
| POST | `/api/reports/daily/generate` | admin, manager, operator, ads_operator, product_researcher | `reports.ts:141` |
| POST | `/api/reports/period/generate` | admin, manager, operator, ads_operator, product_researcher | `reports.ts:222` |

#### manage_rules（3 个写端点）

| 方法 | 路径 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- |
| PATCH | `/api/rules/:ruleId` | admin, manager | `rules.ts:76` |
| DELETE | `/api/rules/:ruleId/config` | admin, manager | `rules.ts:93` |
| POST | `/api/rules/run` | admin, manager | `rules.ts:54` |

#### manage_workflow（31 个写端点）

| 方法 | 路径 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- |
| POST | `/api/ai/analyze-listing` | admin, manager, operator, ads_operator, product_researcher | `ai.ts:228` |
| POST | `/api/ai/analyze-review-voc` | admin, manager, operator, ads_operator, product_researcher | `ai.ts:261` |
| POST | `/api/ai/daily-brief` | admin, manager, operator, ads_operator, product_researcher | `ai.ts:216` |
| POST | `/api/ai/research-product` | admin, manager, operator, ads_operator, product_researcher | `ai.ts:272` |
| PUT | `/api/ai/runs/:id/actions/:actionIndex/feedback` | admin, manager, operator, ads_operator, product_researcher | `ai.ts:175` |
| POST | `/api/ai/runs/:id/product-launch-brief/tasks` | admin, manager, operator, ads_operator, product_researcher | `ai.ts:199` |
| POST | `/api/events/:id/acknowledge` | admin, manager, operator, ads_operator, product_researcher | `insight-events.ts:278` |
| POST | `/api/events/:id/convert-to-task` | admin, manager, operator, ads_operator, product_researcher | `insight-events.ts:300` |
| POST | `/api/events/:id/ignore` | admin, manager, operator, ads_operator, product_researcher | `insight-events.ts:289` |
| PATCH | `/api/insight-events/:id/assignee` | admin, manager, operator, ads_operator, product_researcher | `insight-events.ts:262` |
| PATCH | `/api/insight-events/:id/note` | admin, manager, operator, ads_operator, product_researcher | `insight-events.ts:249` |
| POST | `/api/insight-events/:id/review` | admin, manager, operator, ads_operator, product_researcher | `insight-events.ts:356` |
| PATCH | `/api/insight-events/:id/status` | admin, manager, operator, ads_operator, product_researcher | `insight-events.ts:236` |
| POST | `/api/insight-events/:id/watch` | admin, manager, operator, ads_operator, product_researcher | `insight-events.ts:322` |
| POST | `/api/insight-events/generate` | admin, manager, operator, ads_operator, product_researcher | `insight-events.ts:213` |
| POST | `/api/insight-events/review-due/evaluate` | admin, manager, operator, ads_operator, product_researcher | `insight-events.ts:205` |
| POST | `/api/promotions` | admin, manager, operator, ads_operator, product_researcher | `promotions.ts:73` |
| PATCH | `/api/promotions/:id` | admin, manager, operator, ads_operator, product_researcher | `promotions.ts:82` |
| POST | `/api/promotions/:id/tasks` | admin, manager, operator, ads_operator, product_researcher | `promotions.ts:96` |
| POST | `/api/sops` | admin, manager, operator, ads_operator, product_researcher | `sops.ts:91` |
| PATCH | `/api/sops/:id` | admin, manager, operator, ads_operator, product_researcher | `sops.ts:124` |
| POST | `/api/sops/:id/archive` | admin, manager, operator, ads_operator, product_researcher | `sops.ts:142` |
| POST | `/api/sops/:id/publish` | admin, manager, operator, ads_operator, product_researcher | `sops.ts:134` |
| POST | `/api/tasks` | admin, manager, operator, ads_operator, product_researcher | `tasks.ts:208` |
| PATCH | `/api/tasks/:id` | admin, manager, operator, ads_operator, product_researcher | `tasks.ts:292` |
| PUT | `/api/tasks/:id` | admin, manager, operator, ads_operator, product_researcher | `tasks.ts:293` |
| POST | `/api/tasks/:id/complete` | admin, manager, operator, ads_operator, product_researcher | `tasks.ts:326` |
| POST | `/api/tasks/:id/notes` | admin, manager, operator, ads_operator, product_researcher | `tasks.ts:344` |
| POST | `/api/tasks/:id/review` | admin, manager, operator, ads_operator, product_researcher | `tasks.ts:372` |
| POST | `/api/tasks/:id/submit` | admin, manager, operator, ads_operator, product_researcher | `tasks.ts:354` |
| POST | `/api/tasks/:id/transition` | admin, manager, operator, ads_operator, product_researcher | `tasks.ts:295` |

#### ANY_AUTHENTICATED（1 个写端点）

| 方法 | 路径 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- |
| POST | `/api/review-documents/search` | admin, manager, operator, ads_operator, product_researcher, viewer, developer | `review-documents.ts:61` |

> 代码注释已声明「Search is a read-only POST because vectors and scoped filters can exceed a URL's practical size」，属有意为之。

#### FALLBACK — `role === "admin" || role === "operator"`（48 个写端点，**只有兜底保护**）

| 方法 | 路径 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- |
| POST | `/api/agent-os/actions` | admin, operator | `agent-os.ts:350` |
| PATCH | `/api/agent-os/actions/:id` | admin, operator | `agent-os.ts:372` |
| POST | `/api/agent-os/actions/:id/execute` | admin, operator | `agent-os-actions.ts:22` |
| POST | `/api/agent-os/actions/:id/verify` | admin, operator | `agent-os-actions.ts:33` |
| POST | `/api/agent-os/decisions` | admin, operator | `agent-os-intelligence.ts:152` |
| DELETE | `/api/agent-os/decisions/:id` | admin, operator | `agent-os-intelligence.ts:180` |
| PATCH | `/api/agent-os/decisions/:id` | admin, operator | `agent-os-intelligence.ts:169` |
| POST | `/api/agent-os/experiments` | admin, operator | `agent-os-intelligence.ts:198` |
| DELETE | `/api/agent-os/experiments/:id` | admin, operator | `agent-os-intelligence.ts:225` |
| PATCH | `/api/agent-os/experiments/:id` | admin, operator | `agent-os-intelligence.ts:214` |
| POST | `/api/agent-os/goals` | admin, operator | `agent-os.ts:192` |
| PATCH | `/api/agent-os/goals/:id` | admin, operator | `agent-os.ts:213` |
| POST | `/api/agent-os/memory` | admin, operator | `agent-os.ts:246` |
| PATCH | `/api/agent-os/memory/:id` | admin, operator | `agent-os.ts:264` |
| POST | `/api/agent-os/opportunities` | admin, operator | `agent-os-intelligence.ts:107` |
| DELETE | `/api/agent-os/opportunities/:id` | admin, operator | `agent-os-intelligence.ts:134` |
| PATCH | `/api/agent-os/opportunities/:id` | admin, operator | `agent-os-intelligence.ts:124` |
| PATCH | `/api/agent-os/signals/:id` | admin, operator | `agent-os-signals.ts:84` |
| POST | `/api/agent-os/signals/:id/investigate` | admin, operator | `agent-os-signals.ts:48` |
| POST | `/api/agent-os/supervisor/plan` | admin, operator | `agent-os.ts:156` |
| POST | `/api/agent-os/workflows/execute` | admin, operator | `agent-os-workflows.ts:43` |
| POST | `/api/agent-os/workflows/runs` | admin, operator | `agent-os.ts:292` |
| PATCH | `/api/agent-os/workflows/runs/:id` | admin, operator | `agent-os.ts:314` |
| POST | `/api/agent-os/workflows/runs/:id/resume` | admin, operator | `agent-os-workflows.ts:59` |
| POST | `/api/agent/actions/:id/approve` | admin, operator | `agent.ts:348` |
| POST | `/api/agent/actions/:id/execute` | admin, operator | `agent.ts:383` |
| POST | `/api/agent/actions/:id/modify` | admin, operator | `agent.ts:371` |
| POST | `/api/agent/actions/:id/reject` | admin, operator | `agent.ts:359` |
| POST | `/api/agent/runs/:id/cancel` | admin, operator | `agent.ts:267` |
| POST | `/api/agent/sessions` | admin, operator | `agent.ts:117` |
| POST | `/api/agent/sessions/:id/runs` | admin, operator | `agent.ts:164` |
| PATCH | `/api/alerts/:id/status` | admin, operator | `operations.ts:20` |
| POST | `/api/categories` | admin, operator | `categories.ts:34` |
| DELETE | `/api/categories/:id` | admin, operator | `categories.ts:80` |
| PATCH | `/api/categories/:id` | admin, operator | `categories.ts:60` |
| POST | `/api/keywords` | admin, operator | `keywords.ts:34` |
| DELETE | `/api/keywords/:id` | admin, operator | `keywords.ts:83` |
| PATCH | `/api/keywords/:id` | admin, operator | `keywords.ts:80` |
| PUT | `/api/keywords/:id` | admin, operator | `keywords.ts:81` |
| POST | `/api/products` | admin, operator | `products.ts:58` |
| PATCH | `/api/products/:id` | admin, operator | `products.ts:204` |
| POST | `/api/products/:id/inventory-plan/task` | admin, operator | `inventory.ts:96` |
| POST | `/api/products/:id/inventory-setting` | admin, operator | `inventory.ts:130` |
| POST | `/api/products/:id/listing-snapshots` | admin, operator | `listing-health.ts:75` |
| POST | `/api/products/:id/metrics` | admin, operator | `products.ts:103` |
| POST | `/api/products/:id/profit-plan/task` | admin, operator | `profit.ts:111` |
| POST | `/api/products/:id/reviews` | admin, operator | `review-voc.ts:102` |
| POST | `/api/users` | admin, operator（**另有 `requireRole("admin")` 兜住**） | `auth.ts:212` |

#### public / session（3 条）

| 方法 | 路径 | 说明 | 注册位置 |
| --- | --- | --- | --- |
| POST | `/api/auth/login` | 中间件白名单；限流 10 次/15min（生产） | `auth.ts:168` |
| POST | `/api/auth/register-first-user` | 中间件白名单；需 loopback + 生产需 setup token | `auth.ts:115` |
| POST | `/api/auth/logout` | 只需登录（`requiresBusinessCapability` 显式豁免） | `auth.ts:186` |

## 1.5 需要能力校验的 GET（6 条，修复后）

| 方法 | 路径 | 分支 | 通过的角色 | 注册位置 |
| --- | --- | --- | --- | --- |
| GET | `/api/category-products/:asin/open` | manage_competitors | admin, manager, operator, product_researcher | `competitors.ts:374` |
| GET | `/api/competitors/:asin/open` | manage_competitors | admin, manager, operator, product_researcher | `competitors.ts:447` |
| GET | `/api/reports/daily.md` | manage_reports | admin, manager, operator, ads_operator, product_researcher | `reports.ts:107` |
| GET | `/api/reports/daily.pdf` | manage_reports | admin, manager, operator, ads_operator, product_researcher | `reports.ts:120` |
| GET | `/api/reports/daily.xlsx` | manage_reports | admin, manager, operator, ads_operator, product_researcher | `reports.ts:152` |
| GET | `/api/reports/period.pdf` | manage_reports | admin, manager, operator, ads_operator, product_researcher | `reports.ts:200` |

**最危险的三个端点（按「绕过能力映射的代价」排序）**

1. `DELETE /api/collectors/detail-retries/:asin`（`collectors.ts:241`）—— 唯一一个**不依赖 `\d+` 正则**的 collection 写：能力判定靠 `[A-Za-z0-9]+`，如果 asin 里出现 `-`/`_`，能力判定会静默落到 `admin||operator` 兜底（当前 handler 只接受 `^[A-Z0-9]{10}$`，所以**当前不可利用**，但正则不一致属于隐患，见 P3-16）。
2. `POST /api/data-sources/:id/sync`（`data-sources.ts:333`）—— 数据源域里唯一被 manager/operator 触达的写端点（见 1.4 注）。
3. `POST /api/users`（`auth.ts:212`）—— 中间件兜底放行 operator，只靠 handler 内 `requireRole("admin")` 兜住；`manage_users` 能力在路由层完全未使用，一旦有人删掉那行 `requireRole`，operator 立刻能建用户（P2-2）。

## 1.6 跨租户（IDOR）结论

逐条核对结果：**未发现可跨 org 读写的 `/:id` 端点**。三种保护形态在代码里都成立：

| 形态 | 例子 | 结论 |
| --- | --- | --- |
| 路由把 orgId 传给 store，store 用它过滤 | `store.getCategoryMonitor(id, orgId)`（`categories.ts:63`）、`store.getKeyword(id, orgId)`（`keywords.ts:61`）、`store.getCompetitor(id, orgId)`（`competitors.ts:306`）、`store.getAiRun(id, orgId)`（`ai.ts:180`）、`store.getAgentRun(id, orgId)`（`agent.ts:105`）、`store.getJobStatus(id, orgId)`（`operations.ts:53`）、`store.getNotificationSchedule(id, orgId)`（`notifications.ts:50`）、`store.getAlertRule(orgId, ruleId)`（`rules.ts:68`）、`store.getReviewDocument(id, orgId)`（`review-documents.ts:83`） | ✓ 传下去了 |
| store 只按 id 取，路由自己比对 `row.orgId` | `requireOrganizationTask()`（`tasks.ts:74-80`）、`products.ts` 全部 `/:id`、`sops.ts:29-35`、`promotions.ts:170-176`、`data-sources.ts:399/452/470/492`、`stores.ts:75`、`listing-health.ts:68`、`insight-events.ts:197/228/304` | ✓ 比对了 |
| 先做归属校验，再调不带 orgId 的 store 方法 | `keywords.ts:119-129`（`listKeywordSerpSummaries` / `listKeywordCompetition`）、`tasks.ts:195/203`（`listTaskNotes` / `listEventsForTask`）、`profit.ts:164`（`upsertProfitSetting`）、`review-voc.ts:108`（`upsertProductReview`）、`competitors.ts:299`（`captureCompetitorDailyKpiSnapshot(orgId, date)` 带 org） | ✓ 前置校验 |

唯一「看起来可疑但实际安全」的是 `store.getReviewVocSummary(id, { orgId })`（`review-voc.ts:72`）和 `getProductListingHealth`（org 由 store 的 `whereEq` 或路由二次比对兜住，二者都验证过）。

---

# 二、问题清单

## P0 — 无

见「结论摘要」的 4 条否证。

## P1 — 已修（2 项，4 个端点）

### P1-1 `/api/events…` 别名写端点没有进 `manage_workflow` 分支（3 个端点）

- **位置**：`routes/insight-events.ts:278`（acknowledge）、`:289`（ignore）、`:300`（convert-to-task）注册在 `/api/events/:id/…`；`business-request-authorization.ts` 只匹配 `request.path.startsWith("/api/insight-events")`。
- **根因**：同一批 handler 被注册在两个前缀下（正式 `/api/insight-events` + 别名 `/api/events`），能力映射只写了正式前缀，别名掉到末尾兜底 `role === "admin" || role === "operator"`。
- **用户影响**：`manager` / `ads_operator` / `product_researcher` 在正式路径上可以「确认/忽略/转任务」，在别名上一律 **403**。同一业务动作因为调用哪个 URL 而结果不同——历史上最典型的漏映射形态。
- **修复**：把 `/api/events` 并进与 `/api/insight-events` **完全相同**的分支（`hasBusinessCapability(role, "manage_workflow")`），未改末尾兜底、未放宽任何能力。路由内的 `requireOperatorOrAdmin()`（= manage_workflow）仍是第二道闸，因此实际生效集合 = manage_workflow ∩ manage_workflow，没有放大。
- **回归测试**：
  - `src/business-request-authorization.test.ts`：对 `acknowledge` / `ignore` / `convert-to-task` 各用 `it.each` 覆盖 **7 个角色**，断言 `canModifyBusinessRequest(role, /api/events/…) === canModifyBusinessRequest(role, /api/insight-events/…)`；另加「manage_workflow 角色全通过」「只读角色全拒绝」两条。
  - `src/routes/route-alias-authorization.test.ts`（新增，supertest + 内存库 + 真实登录）：manager 调 `/api/events/:id/acknowledge` / `ignore` / `convert-to-task` 必须 **404「insight event not found」**（证明 handler 被走到），且与 `PATCH /api/insight-events/:id/status` 的状态码/响应体逐字相同；viewer 必须 403。

### P1-2 `GET /api/category-products/:asin/open` 掉到兜底，与 `/api/competitors/:asin/open` 不一致（1 个端点）

- **位置**：`routes/competitors.ts:374`（category-products）vs `:447`（competitors）；两个 handler 都做「跳转 Amazon 商品页」。
- **根因**：`canModifyBusinessRequest` 的 competitor 前缀只列了 `/api/competitors` 与 `/api/asin-watch-states`，漏了同文件注册的 `/api/category-products`。
- **用户影响**：`manager` / `product_researcher` 在 BSR 类目商品视图点「在 Amazon 打开」得到 **403**，而在竞品池点同一个动作正常。
- **修复**：`/api/category-products` 并入 `manage_competitors` 分支（与正式路径同分支）。
- **回归测试**：`business-request-authorization.test.ts` 的 `it.each(USER_ROLES)` 断言两个 `/open` 端点对每个角色结果相同；`route-alias-authorization.test.ts` 断言 manager 两个端点都到 handler（404「category product link not found」/「product link not found」），viewer 两个都 403。

### 红 → 绿证据

修改前先跑新测试（把两处分支条件临时移除）：

```
Test Files  2 failed (2)
     Tests  11 failed | 22 passed (33)
Error: expected 404 "Not Found", got 403 "Forbidden"
  · lets a manager acknowledge/ignore an event through the /api/events alias
  · matches the canonical /api/insight-events status route for every alias action
  · lets a manager convert an /api/events alias item into a task (handler reached)
  · lets a manager open a category product on Amazon like the competitor twin
  · 7 条 role×capability 参数化用例
```

恢复修复后：

```
✓ src/business-request-authorization.test.ts (28 tests) 22ms
✓ src/routes/route-alias-authorization.test.ts (5 tests)
Test Files  2 passed (2)
     Tests  33 passed (33)
```

## P2 — 只报不改

### P2-1 48 个写端点只有 `admin||operator` 兜底，其中 31 个 Agent/Agent-OS 写端点明显应属 `manage_workflow`

- **事实**：`manage_workflow` 覆盖 admin/manager/operator/ads_operator/product_researcher；这 31 个端点只覆盖 admin/operator。因此 manager 能**读** `/api/agent/sessions`、`/api/agent-os/goals` 等，却不能**写**（403）。
- **建议映射**（需产品确认，故不改）：`/api/agent*` + `/api/agent-os*` → `manage_workflow`；`/api/keywords`、`/api/categories`、`/api/products*` 若要保留 manager 只有读权限，则现状即预期，但应显式写成独立分支而不是靠兜底。
- **为什么只报**：这是**放宽**写权限，必须产品/安全拍板；改了会影响 5 个角色的权限面。

### P2-2 `manage_users` 能力声明了但路由层从未使用

- `packages/shared` 定义 `manage_users`（admin 独有），`apps/api` 内 **零引用**；`POST /api/users` 的 admin 限制只来自 handler 里的 `requireRole("admin")`，中间件只给了 `admin||operator` 兜底。
- **风险**：任何人删掉 `auth.ts:212` 的 `requireRole("admin")`，operator 立刻能创建用户（并可选 `orgId`，虽然后面有同 org 校验）。
- **建议**：把 `/api/users` 映射到 `manage_users`（`role === "admin"` 的等价写法），形成双保险。属权限矩阵变更，交 lead 决策。

### P2-3 `sessionOrganizationId()` 的 `?? 1` 是 fail-open 兜底，且复制了 6 份

- 位置：`routes/categories.ts:214`、`brand-playbooks.ts:37`、`competitors.ts:155`、`insights.ts:209`、`notifications.ts:75`、`operations.ts:78`（`competitors.ts` 内部还有 `requireSessionContext()` 会抛 401，但读端点用的是这个 `?? 1`）。
- **可达性分析（重要）**：生产环境**不可达**——全局中间件对所有 `/api/*` 先做 session 校验，没有 session 直接 401，`NODE_ENV !== "test"` 时没有匿名旁路。可被利用的两个前提：① `NODE_ENV === "test"`（`server.ts:188` 会放行全部匿名请求）；② 未来把任何公开路由挂在上述文件里。
- **后果**（一旦触发）：匿名请求以 `org 1` 身份读写，构成跨租户泄漏。
- **建议**：改成 `requireSessionContext()`（抛 401）或集中到 `routes/http-utils.ts`，并删掉 6 份复制。属跨 6 文件的小重构 + 会影响大量依赖匿名访问的既有测试，故只报不改。

## P3 — 只报不改（14 项）

| # | 问题 | 证据 | 影响 |
| --- | --- | --- | --- |
| P3-1 | `validateIdParam()` 接受非整数：`Number("1.5")`→1.5、`"1e3"`→1000、`"0x10"`→16，只要 `Number.isFinite && >=1` 就通过；而 `validation.ts:132` 的 `idParamSchema`（`^\d+$`）几乎是死代码（仅 `sops.ts:152` 用 `void idParamSchema` 消警告） | `routes/validation.ts:396-402` | 非法 id 返回 404 而不是 400；且 `/api/categories/:id/collect` 这类靠 `\d+` 正则做能力判定的路径，非数字 id 会静默 fallback 到 `admin\|\|operator` |
| P3-2 | `getDate()` 不校验 `YYYY-MM-DD`：`optionalString(request.query.date) ?? isoDate()`，`?date=abc` 会被原样送进报告/SQL | `routes/http-utils.ts:4-6` vs 各文件里 `z.string().regex(/^\d{4}-\d{2}-\d{2}$/)` | 同一参数在不同端点行为不一致（有的 400、有的静默空结果）；`GET /api/reports/daily?date=abc` 会拿脏日期去拼报告 |
| P3-3 | `decodeURIComponent()` 对 Express 已解码的 params 二次解码 | `insight-events.ts:409`（`validateEventId`）、`:538`（`validateAsin`）、`tasks.ts:57` | `%E0%A4%A` 这类非法序列抛 `URIError` → 全局 handler → **500**（应为 400）；`%2541` 会被解两次 |
| P3-4 | `optionalNumber()` 接受负数与无上界；9 个 GET（`/api/alerts`、`/api/snapshots`、`/api/activity-events`、`/api/bsr/{history,quality,changes}`、`/api/action-insights`、`/api/changes`、`/api/product-price-history`）把 `limit`/`offset` 原样交给 store | `routes/http-utils.ts:15-19` | 目前安全（store 侧 `clampLimit(…, 1000)` / `clampOffset()` 兜住，已抽查 `profit-store.ts:174`），但路由层没有第二道闸 |
| P3-5 | 跨租户暴露进程级状态：`GET /api/collect/worker-status`、`/api/collectors/worker-status`、`/api/collectors/detail-cache`、`/api/collectors/browser-pool` 返回全局 worker/browser/cache 状态（worker pid、host、心跳），不带 org 维度 | `operations.ts:73`、`collectors.ts:259/264/704` | 任何登录角色可读基础设施信息（含 `developer`/`viewer`）。属信息泄露下限问题 |
| P3-6 | `createShellPollCache()` 把 resetter 塞进模块级 `Set` 且**从不移除** | `collectors.ts:115-139` | 每创建一个 app 泄漏一个闭包；测试里通常一用例一个 app（170 个测试文件） |
| P3-7 | 直接读 `request.body?.x` 绕过 Zod：`POST /api/collect/run` 的 `body.date`/`body.forceRefresh`/`body.keywordId`、`POST /api/categories/:id/collect`、`POST /api/categories/collect/run`、`POST /api/notifications/schedules/:id/send` 的 `body.date`；其中 `keywords.ts:140` 用裸 `Number(request.body.keywordId)` | `keywords.ts:137-140`、`categories.ts:52-53,98-99`、`notifications.ts:65` | `{"keywordId": true}` → `Number(true)`=1；`{"keywordId":"abc"}` → NaN → 404。归属校验仍在（`getKeyword(id, orgId)`），所以不越权，但输入校验不统一 |
| P3-8 | `alertStatusSchema` 全部字段可选，`PATCH /api/alerts/:id/status` 收到 `{}` 时按 `"viewed"` 静默写入 | `validation.ts:77-79` + `operations.ts:23` | 空请求会改数据 |
| P3-9 | 非法枚举被静默丢弃而不是 400：`parseCompetitorSourceType`/`parseCompetitorTier`/`parseBsrSourceType` 返回 `undefined` | `competitors.ts:521-530,551-560`、`insights.ts:214-216` | 用户以为过滤生效，实际拿到全量（`?tier=coree` 静默失效） |
| P3-10 | `/api/collectors/duration-trend` 用 `Number(request.query.days) \|\| 7` 而非 `optionalNumber` | `collectors.ts:697` | 与其余 12 处写法不一致；`?days=0` 会变成 7 |
| P3-11 | 契约不一致：`GET /api/competitors/:id` 原样返回内部行对象（**含 `orgId`**），而 `GET /api/competitors` 用 `toCompetitorListPayload()` 剥掉 `orgId` 等 10 个字段 | `competitors.ts:338`（`response.json(competitor)`）vs `:290`（`.map(toCompetitorListPayload)`） | 同一资源两个端点字段集不同；list 端点的投影白名单一旦漂移，前端会静默拿到 undefined |
| P3-12 | `requireOperatorOrAdmin` 同名不同义：`sops.ts:23`/`insight-events.ts:137`/`tasks.ts:44` 检查 `manage_workflow`；`products.ts:35`/`review-voc.ts:47`/`inventory.ts:56`/`listing-health.ts:43` 硬编码 `role === "admin" \|\| role === "operator"` | 见各文件行号 | 后者无法通过改能力矩阵调整权限（多角色进来时会漏改）；`assign_tasks` 能力只在 handler 内用，映射层完全没有 |
| P3-13 | 错误语义两处脆弱：① 全局 handler 在**非生产**环境把 `error.message` 原样返回；② `tasks.ts` 靠 `message.includes("not found")` / `includes("Illegal task transition")` 把 store 异常翻译成 404/409 | `server.ts:363-370`、`tasks.ts:275-289,309-323` | ① 开发/测试环境会泄漏 SQL 与内部信息（生产 ≥500 已脱敏）；② 任何 message 里含 "not found" 的存储错误都会被伪装成 404，掩盖真实 500 |
| P3-14 | 161 个 GET 完全不受能力约束：`viewer`/`developer`（零能力）可读全部业务数据；仅 profit（`profit.ts:61`）、ads（`ads.ts:61`）、报告下载（`reports.ts`）在 handler 内有读权限分级 | 见 1.3 / 1.5 | 与「viewer = 只读」的既有设计一致，**不算 bug**；但 `developer` 能力为零却满读，建议确认是否预期 |

补充两条「确认无问题、不必修」的观察：

- **P3-15** `POST /api/data-sources/:id/sync` 走 `manage_collection`（manager/operator 可触发 SP-API 同步），而同域其它写只有 admin。这是 `business-request-authorization.test.ts:10` **明确断言**的既有行为，属有意设计，不动。
- **P3-16** `collectionDeletePaths` 用 `[A-Za-z0-9]+` 匹配 asin，与 handler 的 `^[A-Z0-9]{10}$` 不一致；含 `-`/`_` 的 asin 会掉到兜底分支。当前 handler 先做正则校验，**不可利用**，仅记录。

## 路由顺序 / 重复注册 / 死路由：全部通过

| 检查项 | 结论 | 证据 |
| --- | --- | --- |
| 同 `method+path` 重复注册 | **0 条** | 独立脚本扫描 294 条注册；`npm run verify:openapi-routes` 的 `duplicateRoutes: []` |
| 参数路由挡住同名固定路由（`/:id` 早于 `/kpis` 等） | **0 条** | 按 server.ts 真实注册顺序（不是文件名字母序）做同段位兼容匹配，无「先注册 `/:x` 后注册字面量」 |
| 固定路径 / 参数路径顺序 | 全部正确 | `/api/competitors/kpis`(294) < `/:id`(338)；`/api/tasks/execution.csv`(112)、`/team-performance`(129) < `/:id`(185)；`/api/sops/page`(38) < `/:id`(85)；`/api/insight-events/{top-summary,filter-options,review-due,trend}` < `/:id`(275)；`/api/data-sources/:id/{mapping-issues,runs,health}` < `PATCH /:id`(492)；`/api/agent-os/workflows/templates` 不被 `runs` 系列挡 |
| 全局中间件是否挡在 static 之后 | 否，顺序正确 | `helmet → cors → json → rateLimit → sessionLoader → auth → static → routes → SPA fallback → errorHandler`（`server.ts:80-370`），错误处理中间件在最外层 |
| 是否用 200 返回失败语义 | **无** | 逐个检查 128 个写端点，失败一律 4xx/5xx（`data-source-import-runner` 的 200 是「导入完成（含逐行错误）」的业务语义，`failedCount` 在 body 里） |

## OpenAPI 契约

```
npm run verify:openapi-routes
{ "ok": true, "issues": [], "routeCount": 294, "directEndpointCount": 5,
  "openApiCount": 299, "missingRoutes": [], "undocumentedOpenApi": [], "duplicateRoutes": [] }

npm run test:openapi-routes
✓ scripts/verify-openapi-route-coverage.test.mjs (4 tests)
```

**结论：路由 ↔ OpenAPI 零偏差**，无须改 `openapi.json`（本轮修复未新增/删除端点，只是权限映射，契约不变）。

---

# 三、改动清单

| 文件 | 改动 | 说明 |
| --- | --- | --- |
| `apps/api/src/business-request-authorization.ts` | +14 行（2 处分支条件 + 注释） | P1-1：`/api/events` 并入 `manage_workflow` 分支；P1-2：`/api/category-products` 并入 `manage_competitors` 分支。**未改**兜底、未改 `collectionWritePaths`/`collectionDeletePaths`、未改任何能力定义 |
| `apps/api/src/business-request-authorization.test.ts` | 重写扩展（7 → 28 用例） | 新增别名等价参数化测试（3 个 action × 7 个 role）、`/open` 双端点等价、manage_workflow 全通过、只读角色全拒绝 |
| `apps/api/src/routes/route-alias-authorization.test.ts` | 新增（5 用例） | supertest + 内存库 + 真实登录的端到端回归：manager 必须到达 handler，viewer 必须 403，别名与正式路径状态码/响应体逐字一致 |
| `apps/api/src/server.ts` | **未改** | 通读后无 P0/P1 |
| `apps/api/src/routes/**` 其它文件 | **未改** | 只读审查；P2/P3 一律只报告 |

文档：本文件。

# 四、验证结果

| 命令 | 结果 |
| --- | --- |
| `cd apps/api && npx tsc --noEmit` | **通过**（exit 0） |
| `npm --workspace @amazon-monitor/api run test:unit` | **全绿**：`Test Files 172 passed (172)`、`Tests 1251 passed (1251)`（本分支贡献 1 个新测试文件 + 18 个用例：授权单测 15 → 28，端到端新增 5。基线 170 文件 / 1205 用例是任务下发时的快照，差额其余来自其它分支同期新增的 api 用例） |
| `npm run verify:openapi-routes` | **ok:true**，294+5=299 全覆盖，0 缺失 / 0 未文档化 / 0 重复 |
| `npm run test:openapi-routes` | **4/4 通过** |
| 新增测试（红） | 11 failed / 22 passed —— 全部是 `expected 404, got 403` |
| 新增测试（绿） | 33/33 通过 |
| 未触碰 | `apps/api/src/store/**`、`apps/web/**`、`packages/**`、`data/amazon-monitor.sqlite`、`scripts/**`；未 `git checkout/stash/commit/revert` |

# 五、覆盖度说明（老实交代）

- 完整通读：`server.ts`、`business-request-authorization.ts`、`routes/{validation,http-utils,auth,keywords,categories,competitors,products,tasks,collectors,data-sources,insight-events,insights,operations,notifications,reports,profit,inventory,listing-health,review-voc,review-documents,review-insights,ai,rules,sops,stores,promotions,data-quality,brand-playbooks,ads}.ts`（约 7000 行）。
- 重点抽查（按 orgId / 能力 / 路由注册行 grep + 关键片段精读）：`routes/agent.ts`、`routes/agent-os*.ts`（6 个文件，约 4900 行）。这 6 个文件的**全部 31 个写端点都在 P2-1 的兜底清单里**，且 org 过滤抽查（`getAgentRun(orgId)`、`listActionProposals({orgId})`、`store.agentOs.*` 全部带 `organizationId`）通过；但未逐行通读，若后续要给 Agent 域定能力，建议再单独过一遍。
- store 层只读：为了验证「路由传的 orgId 有没有被 store 用上」，抽查了 `store/{profit,inventory,queue,review-document,ai-run}-store.ts` 的对应函数；store 的其它部分（含并发在改的内容）不在本分支范围。
