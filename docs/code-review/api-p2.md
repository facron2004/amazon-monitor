# API P2 批次 B — 路由授权显式化 / 报告转义 / 凭据脱敏 / PDF 复用 / trust proxy

- 日期：2026-12-05
- 任务：`task-9`「P2 批次 B — 路由授权显式化 / 报告转义 / 凭据脱敏 / PDF 复用 / trust proxy」
- 范围（只改这些）：`apps/api/src/routes/**`、`apps/api/src/server.ts`、
  `apps/api/src/business-request-authorization.ts`(+test)、`apps/api/src/reports/**`、
  `apps/api/src/notifications/**`、`apps/api/src/amazon/proxy-pool.ts`、新增测试，本报告。
- 未改：`apps/api/src/store/**`、`apps/web/**`、`packages/shared/**`、`scripts/**`、
  `AGENTS.md`、`package.json`、`apps/api/src/openapi.json`（未新增/删除任何端点，契约不变）。
- 纪律：未 revert / checkout / stash / commit；未连生产库；未启动 Playwright 采集。
- 越界说明（透明记录）：为 B3 在 `apps/api/src/notifier.ts` 改了一行（该文件不在白名单，
  但发送日志的写库点只在那里，详见 B3）；B8 使 5 个既有测试失去依赖的 fail-open，
  因此改了 `notification.test.ts`、`category-intelligence.test.ts`、`server.test.ts`
  与 `routes/{brand-playbooks,insights}.test.ts` 让它们真实登录（这些正是「假通过」本身，详见 §8.4）。

---

## 0. 结论摘要

| 项 | 内容 | 状态 | 角色/契约影响 |
| --- | --- | --- | --- |
| **B1** | 48 个「admin\|operator 兜底」写端点 → 显式策略表；兜底改为 fail-closed + 限频 warn；`POST /api/users` 收紧到 `manage_users` | ✅ 已修 + 回归测试（红→绿） | **46 个端点能通过的角色集合完全不变**；`POST /api/users` 影响面不变（admin），拒绝点从 handler 前移到中间件；**新增路由不再静默继承策略** |
| **B2** | Markdown 报告的采集数据（标题/品牌/ASIN/AI 输出）最小转义：换行/控制字符 → 空格，`\` `` ` `` `*` `_` `\|` 转义；PDF 表格按 `\|` 正确切格并还原可见字符 | ✅ 已修 + 测试 | 报告文本仅在**含上述字符**时变化；正常标题渲染一致 |
| **B3** | 通知发送日志 `target` 写入前脱敏（host + 路径分支 + 末 4 位），schedule 行保留完整 URL | ✅ 已修 + 测试 | 飞书发送日志/接口响应里不再有 webhook token；邮件 target 不变 |
| **B4** | 代理池耗尽 → 限频 warn + 进程级计数，并在 `GET /api/collectors/browser-pool` 暴露 `proxy` 诊断 | ✅ 已修 + 测试 | 行为不变（仍直连），只增加日志与只读字段 |
| **B5** | PDF 渲染器改为进程内懒加载单例浏览器 + 复用 page + 串行渲染 + 退出关闭；launcher 可注入 | ✅ 已修 + 测试 | `ReportPdfRenderer` 签名不变 |
| **B6** | `trust proxy` 改为 opt-in（`TRUST_PROXY`），默认关；非法值启动即失败 | ✅ 已修 + 测试 | 默认行为与改造前完全一致；仅显式配置后 `req.ip`/限速桶按转发链计算 |
| **B7** | `useCompetitorActions` 属 web（不动）；api 侧死代码只报告 | ✅ 仅报告 | 无 |
| **B8** | `sessionOrganizationId()` 的 6 份 `?? 1` → 共享 `requireSessionContext/…OrganizationId`（无 session 抛 401） | ✅ 已修 + 测试（红→绿） | 既有**有 session** 的调用行为不变；`NODE_ENV=test` 下匿名请求不再落 org 1（5 个既有测试因此修正为真实登录） |

---

## 1. B1 — 把「偶然兜底」变成「显式策略」

### 1.1 改了什么

`apps/api/src/business-request-authorization.ts`（重写，108 → 约 430 行）：

1. 新增**显式策略表**，按业务域给每个端点写一行（`method` + 精确路径正则 `[^/]+`，
   这样 `:id` 传入非数字也不改变能力判定）：

   | 域 | 端点数 | 新增显式策略 | 能通过的角色 |
   | --- | --- | --- | --- |
   | `agent-os` | 24 | `roles: ["admin","operator"]` | admin, operator（不变） |
   | `agent` | 7 | `roles: ["admin","operator"]` | admin, operator（不变） |
   | `keywords` | 4 | `roles: ["admin","operator"]` | admin, operator（不变） |
   | `categories` | 3 | `roles: ["admin","operator"]` | admin, operator（不变） |
   | `products` | 3 | `roles: ["admin","operator"]` | admin, operator（不变） |
   | `inventory` | 2 | `roles: ["admin","operator"]` | admin, operator（不变） |
   | `profit` | 1 | `roles: ["admin","operator"]` | admin, operator（不变） |
   | `listing-health` | 1 | `roles: ["admin","operator"]` | admin, operator（不变） |
   | `review-voc` | 1 | `roles: ["admin","operator"]` | admin, operator（不变） |
   | `alerts` | 1 | `roles: ["admin","operator"]` | admin, operator（不变） |
   | `users` | 1 | `capability: manage_users` | **admin**（收紧，见 1.3） |
   | **合计** | **48** | | |

   逐端点清单见 1.2。**没有把 Agent/Agent-OS 放宽到 `manage_workflow`**——那是产品/安全
   决策（会让 manager / ads_operator / product_researcher 获得写权限），本轮只做「显式化 +
   fail-closed」，把放宽留给 lead 拍板（见 §9 遗留项 1）。

2. 新增 `resolveBusinessAuthorization(request)`：返回 `{ registered, policy, rule, domain }`，
   把「哪条规则命中」变成可断言的数据（测试与审计用）。`policy.kind` 四种：
   `capability` / `roles` / `authenticated` / `public`。
3. **兜底改为默认拒绝**：任何既没匹配既有能力分支、也不在显式表里的写请求 →
   `canModifyBusinessRequest()` 对所有角色（**包括 admin**）返回 `false`，并打一次
   `console.warn`（按 `METHOD path` 去重，上限 100 条防内存放大）。
4. `/api/auth/{login,register-first-user,logout}` 显式登记为 `public`（会话中间件在它们
   之前短路，永不询问业务策略；登记它们是为了让「每个注册的写路由都有分类」这条不变量成立）。
5. 既有能力分支**一行未动**（order、前缀、`endsWith("/profit-setting")`、`worker-restart`
   admin-only、review-documents 特例），所以已覆盖的 80 个写端点行为零变化。

### 1.2 48 个端点：旧行为 → 新行为（逐端点）

旧行为一律是「末尾 `role === "admin" || role === "operator"`」，新行为是表里的显式策略；
下表「角色集合」列即改造前后实际能通过的角色（**全部保持一致**，`rule` 列为新代码命中的规则 id）。

| 方法 | 路径 | 域 | 角色集合 | 新 rule |
| --- | --- | --- | --- | --- |
| POST | `/api/agent-os/actions` | agent-os | admin, operator | `explicit:agent-os:admin\|operator` |
| PATCH | `/api/agent-os/actions/:id` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/actions/:id/execute` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/actions/:id/verify` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/decisions` | agent-os | admin, operator | 同上 |
| PATCH | `/api/agent-os/decisions/:id` | agent-os | admin, operator | 同上 |
| DELETE | `/api/agent-os/decisions/:id` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/experiments` | agent-os | admin, operator | 同上 |
| PATCH | `/api/agent-os/experiments/:id` | agent-os | admin, operator | 同上 |
| DELETE | `/api/agent-os/experiments/:id` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/goals` | agent-os | admin, operator | 同上 |
| PATCH | `/api/agent-os/goals/:id` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/memory` | agent-os | admin, operator | 同上 |
| PATCH | `/api/agent-os/memory/:id` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/opportunities` | agent-os | admin, operator | 同上 |
| PATCH | `/api/agent-os/opportunities/:id` | agent-os | admin, operator | 同上 |
| DELETE | `/api/agent-os/opportunities/:id` | agent-os | admin, operator | 同上 |
| PATCH | `/api/agent-os/signals/:id` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/signals/:id/investigate` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/supervisor/plan` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/workflows/execute` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/workflows/runs` | agent-os | admin, operator | 同上 |
| PATCH | `/api/agent-os/workflows/runs/:id` | agent-os | admin, operator | 同上 |
| POST | `/api/agent-os/workflows/runs/:id/resume` | agent-os | admin, operator | 同上 |
| POST | `/api/agent/actions/:id/approve` | agent | admin, operator | `explicit:agent:admin\|operator` |
| POST | `/api/agent/actions/:id/reject` | agent | admin, operator | 同上 |
| POST | `/api/agent/actions/:id/modify` | agent | admin, operator | 同上 |
| POST | `/api/agent/actions/:id/execute` | agent | admin, operator | 同上 |
| POST | `/api/agent/runs/:id/cancel` | agent | admin, operator | 同上 |
| POST | `/api/agent/sessions` | agent | admin, operator | 同上 |
| POST | `/api/agent/sessions/:id/runs` | agent | admin, operator | 同上 |
| POST | `/api/keywords` | keywords | admin, operator | `explicit:keywords:admin\|operator` |
| PATCH | `/api/keywords/:id` | keywords | admin, operator | 同上 |
| PUT | `/api/keywords/:id` | keywords | admin, operator | 同上 |
| DELETE | `/api/keywords/:id` | keywords | admin, operator | 同上 |
| POST | `/api/categories` | categories | admin, operator | `explicit:categories:admin\|operator` |
| PATCH | `/api/categories/:id` | categories | admin, operator | 同上 |
| DELETE | `/api/categories/:id` | categories | admin, operator | 同上 |
| POST | `/api/products` | products | admin, operator | `explicit:products:admin\|operator` |
| PATCH | `/api/products/:id` | products | admin, operator | 同上 |
| POST | `/api/products/:id/metrics` | products | admin, operator | 同上 |
| POST | `/api/products/:id/inventory-plan/task` | inventory | admin, operator | `explicit:inventory:admin\|operator` |
| POST | `/api/products/:id/inventory-setting` | inventory | admin, operator | 同上 |
| POST | `/api/products/:id/profit-plan/task` | profit | admin, operator | `explicit:profit:admin\|operator` |
| POST | `/api/products/:id/listing-snapshots` | listing-health | admin, operator | `explicit:listing-health:admin\|operator` |
| POST | `/api/products/:id/reviews` | review-voc | admin, operator | `explicit:review-voc:admin\|operator` |
| PATCH | `/api/alerts/:id/status` | alerts | admin, operator | `explicit:alerts:admin\|operator` |
| POST | `/api/users` | users | **admin** | `explicit:users:manage_users` |

### 1.3 收紧还是放宽？影响哪些角色？

| 端点 | 旧 | 新 | 性质 | 影响 |
| --- | --- | --- | --- | --- |
| 其余 47 个 | 兜底 `admin, operator` | 显式 `admin, operator` | **等价**（角色集合逐字节相同） | 无 |
| `POST /api/users` | 中间件兜底放行 `admin, operator`，再由 handler `requireRole("admin")` 拒绝 operator | `manage_users`（= admin） | **收紧（仅中间件层）** | 实际能建用户的角色仍是 admin（operator 以前是 handler 403、现在是中间件 403）；**如果将来有人删掉 handler 里的 `requireRole("admin")`，operator 也不会再能建用户**——这正是原报告 P2-2 想要的双保险 |
| 任何**未登记**的写路由 | 静默 `admin, operator` | 拒绝所有角色 + warn | 收紧（fail-closed） | 新增写路由若忘记登记会 403（并被测试拦下），不再静默继承策略 |

`GET /api/users`：**未改**（见 §8 B7 报告项 3：它只要求登录，任何角色可列本 org 用户）。

### 1.4 测试

`apps/api/src/business-request-authorization.test.ts`（28 → **210** 用例）：

| 测试名 | 断言 |
| --- | --- |
| `explicit policy for the former admin\|operator fallback → keeps the pre-refactor role set for <METHOD> <path>`（48 条 `it.each`） | 逐端点冻结改造前的角色集合（47 条 = `admin,operator`，`POST /api/users` = `admin`），并断言命中 `explicit:` 规则 |
| `tightens POST /api/users to the manage_users capability (admin only)` | policy 形状 + 7 个角色逐一断言（仅 admin 通过） |
| `labels every former fallback endpoint with its business domain` | 11 个域全部出现在 48 条规则里（漏一个域就红） |
| `fail-closed … → denies an unregistered write for every role, including admin` | 7 个角色全 false、`registered:false`、warn 只打 1 次且文案含路径 |
| `warns once per method+path instead of on every denied request` | 同一 `PATCH /api/unknown-domain/42` 连打 5 次只 warn 1 次 |
| `every registered write route is explicitly classified → resolves a policy for <METHOD> <path>`（**128 条** `it.each`） | 静态扫描 `routes/**` 里全部 `app.<method>("…")` 注册，逐条断言**有显式策略**且 **admin 永不被锁死**；新增写路由漏登记会直接红 |
| `scans a non-trivial number of routes` | 保证扫描本身没退化成 0 条 |
| 原有 28 条（collection / worker-restart / data-sources / `/api/events` 别名 / `/open` 双端点） | 全部保留并通过 |

**红 → 绿证据**（两条方向各做一次）：

```
# 红 1：把兜底换回旧的 admin|operator（等价改造前）
$ npx vitest run src/business-request-authorization.test.ts
Test Files  1 failed (1)
     Tests  2 failed | 208 passed (210)
  · denies an unregistered write for every role, including admin
    AssertionError: expected true to be false
  · warns once per method+path instead of on every denied request
    AssertionError: expected "warn" to be called 1 times, but got 0 times

# 红 2：删掉显式表（模拟「漏登记」）
$ npx vitest run src/business-request-authorization.test.ts
  · 48 条 role-set 冻结用例 + 域用例全红（agent-os / agent / keywords / categories / products / inventory / profit / listing-health / review-voc / alerts 逐条 FAIL）

# 绿：恢复后
$ npx vitest run src/business-request-authorization.test.ts
✓ src/business-request-authorization.test.ts (210 tests)
```

---

## 2. B2 — Markdown 报告对采集数据做最小转义

### 2.1 改了什么

新增 `apps/api/src/reports/markdown-text.ts`：

```ts
escapeMarkdownText(value): string
  // 1) \r \n \u2028 \u2029 与 C0/C1 控制字符 → 单个空格（值再也不能新起一行）
  // 2) 连续空格/NBSP 折叠、trim
  // 3) 转义 \\  `  *  _  |  —— 只转这 5 个真正会改结构的字符
escapeMarkdownTextOr(value, fallback = "-")
```

为什么是这 5 个字符：`|` 会切坏表格行；`` ` `` 未闭合会把后面整段吞成代码；`*` / `_` 会跨值配对成
强调，把后续内容变粗体/斜体（报告「误导」的主要来源）；`\` 是转义符本身。换行最危险——它会
新起一行，而新行可以以 `#`（标题）、`-`（列表）、`|`（表格行）开头，等于让采集值决定报告结构。
正常文本（商品标题里的数字、括号、逗号、`/`、`%`、`#` 非行首、中文）不动，可读性不变。

应用点（都在 `apps/api/src/reports/**`）：

| 文件 | 转义位置 |
| --- | --- |
| `daily-workflow-report.ts` | AI 建议/总结/影响/证据、竞品异动（brand/asin/keyword/changeType/suggestedAction）、Listing 标题变更前后、关键词规则事件、BSR 变化、任务标题、广告异常（SKU/campaignName/message/suggestion）、库存风险（sku/message/suggestion）、站点经营（marketplace/currency） |
| `period-workflow-report-formatter.ts` | 竞品时间线、品牌格局、Listing/Review 问题、任务完成情况、下期建议、SKU 排行、广告/销售表现 |
| `insight-report.ts` | 每日洞察 Markdown 条目（品牌/ASIN/负责人/证据/建议/复盘备注）——**只在 Markdown 出口转义**，同一份文本喂 HTML/邮件时保持原样（HTML 路径自己 `escapeHtml`，多一层 `\` 会变成可见反斜杠） |
| `period-insight-report.ts` | 事件条目、品牌条目、类目结构条目、复盘条目（仅对采集字段调用，内部枚举/标签保持可读） |
| `report-pdf.ts` | `splitTableRow()` 改为**识别 `\|`** 再切格；`inlineMarkdown()` 先还原 `\x → x` 再做 HTML 转义与行内标记，否则 PDF 里会显示字面反斜杠 |

### 2.2 测试

`apps/api/src/reports/markdown-text.test.ts`（7 用例）：

- `collapses every kind of line break so a value cannot start a new Markdown line`（`\n` / `\r\n` / `\u2028` / `\u2029` / 空白折叠）
- `escapes the structural characters that would shear report structure`（`` | `` ` ` `` `*` `_` `\`）
- `strips control characters that would break a line`
- `keeps ordinary product titles readable`（真实标题形态不变）
- `escapes hostile brand / action values in the daily insight sections`（`Evil | Brand *Rush*` → `Evil \| Brand \*Rush\*`，且没有 `# injected` 新行）
- `escapes hostile collected values in the generated report`（真 store + `buildPeriodInsightReport`，含 `categoryName` 里的 `\n| fake | row |` 不产生表格行）
- `leaves benign values untouched so the report stays readable`

`apps/api/src/reports/report-pdf-renderer.test.ts`：

- `keeps an escaped pipe inside one cell and strips the escaping backslash` → `| ACME \| Pro \*2\* |` 渲染成 **1 个** `<td>ACME | Pro *2*</td>`。

**红 → 绿**：

```
# 红：escapeMarkdownText 退化为恒等
$ npx vitest run src/reports/markdown-text.test.ts
     Tests  5 failed | 2 passed (7)
  · escapes the structural characters that would shear report structure
  · collapses every kind of line break …
  · strips control characters that would break a line
  · escapes hostile brand / action values in the daily insight sections
  · escapes hostile collected values in the generated report
# 绿：恢复后 7/7
```

### 2.3 未修/边界（诚实交代）

- `packages/shared/src/markdown-reports.ts`（关键词日报 / 类目日报，作为**附录**拼进运营日报）
  仍直接插值 `change.title` / `signal.content`。该文件属 shared 包，**不在本轮白名单**，
  且改动会影响 web/桌面端共享的报告文本契约 → 留给下一轮（建议与 B2 同一实现复用
  `markdown-text.ts` 的规则）。
- 未转义 `<` / `>`：Web 端不渲染 Markdown、PDF 渲染器先 `escapeHtml` 再处理行内标记，
  产品内没有 Markdown→HTML 的渲染面，保持 `<`/`>` 原样更可读；若以后把 `.md` 交给第三方
  Markdown 渲染器，需要补 HTML 转义。
- 未处理「采集值恰好以 `#`/`-` 开头」的情况：换行已被压平，值只能出现在行中间，
  不构成块级结构。

---

## 3. B3 — 通知发送日志里的 webhook target 脱敏

### 3.1 改了什么

- 新增 `apps/api/src/notifications/redact-target.ts`：

  ```ts
  redactNotificationTarget(channel, target)
  // channel === "feishu" 或 target 是 http(s) → redactWebhookUrl()
  // 否则（邮件地址）原样返回
  redactWebhookUrl(url)
  // https://open.feishu.cn/open-apis/bot/v2/hook/0123…cdef
  //   → https://open.feishu.cn/…/hook/****cdef
  // 规则：保留 scheme+host + 父路径段 + 末 4 位；查询串整体丢弃（自建签名可能带 query secret）
  // 非法 URL：退化为 **** + 末 4 位，绝不返回原文
  ```

- `apps/api/src/notifier.ts`（**唯一越界文件，一行**）：`logNotificationResult()` 里
  `target: schedule.target` → `target: redactNotificationTarget(schedule.channel, schedule.target)`。
  之所以必须在这里：写库点只有这一处，`store` 层不能改（`insertNotificationSendLog(input)`
  签名保持原样，`input.target` 收什么写什么）。
- **schedule 行保留完整 URL**（`amazon_notification_schedule.target` 未改），发送链路照旧。

### 3.2 消费方核对（确认没人依赖完整 target）

| 消费方 | 用法 | 结论 |
| --- | --- | --- |
| `GET /api/notifications/logs`（`routes/notifications.ts:71`） | 原样返回 `NotificationSendLog[]` | 前端 `NotificationLogsPanel.vue` 只渲染 发送时间/计划/**通道**/报告日期/状态/结果，**没有 target 列**（全仓 grep `target` 只命中表单字段） |
| `apps/api/src/agent-os/action-gateway.ts:252` | 按 id 取一条 send log 作为动作结果 | 会看到脱敏值（符合预期，agent 不需要 token） |
| `sendDueNotificationSchedules` / `sendNotificationSchedule` | 发送用的是 `schedule.target`，不是 log.target | 不影响发送 |
| `store/notification-store.ts` | `insertNotificationSendLog` / `listNotificationSendLogs` 纯读写 | 无需改签名 |
| 既有测试 `notification.test.ts`、`notification-organization-scope.test.ts` | 邮件 target 断言（`ops@example.com`） | 邮件不脱敏，保持通过 |

### 3.3 测试

`apps/api/src/notifications/redact-target.test.ts`（9 用例）：

- `keeps host + path branch + last 4 characters of a Feishu webhook token`（feishu + larksuite）
- `drops the query string so a signed webhook secret never reaches the log`
- `leaves email targets untouched (they are not credentials)`
- `redacts any http(s) target even when the channel is mislabelled`
- `masks a non-URL target down to its tail instead of leaking it`
- `never returns the raw token for any realistic webhook shape`
- `persists a redacted webhook target but keeps the schedule able to send`（真 store：log.target 脱敏、`listNotificationSendLogs` 落到库里的也是脱敏值、**schedule 仍是完整 URL**）
- `keeps an email send log readable`
- `redacts the target of a failed delivery too`

（此项目为纯新增脱敏逻辑，红证据即 `git stash` 前的旧 `notifier.ts` 行为：日志里是完整
`https://open.feishu.cn/open-apis/bot/v2/hook/…`；`persists a redacted webhook target…`
用例在旧实现下 `log.target` 会等于完整 URL 而失败。）

---

## 4. B4 — 代理池耗尽不再静默

### 4.1 改了什么

`apps/api/src/amazon/proxy-pool.ts`：

- `getProxy()` **行为不变**（仍返回 `null` 让浏览器直连），但把「为什么 null」区分开：
  - 完全没配代理（`AMAZON_COLLECT_PROXIES` 与 `AMAZON_COLLECT_PROXY_API` 都空）→
    正常直连模式，只累加 `directConnectionRequests`，**不告警**（否则每次启动都刷日志）；
  - 配了代理但全部 `maxFailures` / 动态代理接口失败 / 无可用 → `recordExhausted()`：
    累加 `exhaustedEvents`、记 `lastExhaustedAt`、打 **限频 warn**（首次必打，之后 5 分钟一次）。
  - warn 文案点名风险与处置：`Proxy pool exhausted — launching WITHOUT a proxy. The server's
    real egress IP will be visible to Amazon. activeStatic=0/2, maxFailures=1,
    dynamicApi=disabled, exhaustedEvents=N. Check the proxy provider / AMAZON_COLLECT_PROXIES…`
- 新增 `getDiagnostics(): ProxyPoolDiagnostics`（12 个字段：配置/存活代理数、maxFailures、
  动态 API 是否配置、动态失败次数、直连次数、耗尽次数、最后耗尽时间）。
- `apps/api/src/routes/collectors.ts`：`GET /api/collectors/browser-pool` 响应**追加**一个
  `proxy` 字段（原有 5 个字段不变，纯增量，不需要新端点 → openapi 路由数不变）。

### 4.2 测试

`apps/api/src/amazon/proxy-pool-diagnostics.test.ts`（5 用例）：

- `does not warn when no proxy is configured at all (direct mode is the documented setup)`
- `counts and warns when every configured static proxy has failed`（warn 文案断言 `activeStatic=0/2`）
- `rate-limits the warning while still counting every exhaustion`（3 次耗尽只 1 条 warn，计数=3）
- `counts a dynamic proxy API failure as an exhaustion`
- `keeps the pool usable again after resetFailures even though counters stay cumulative`

`apps/api/src/routes/collectors.test.ts`（改既有用例的响应断言，加 `proxy` 字段）。

### 4.3 未做（需产品/部署决策）

- **没有**改成「拒绝启动该 job」。耗尽即直连是既有行为，改成硬失败会改变采集成功率语义
  （有些部署就是拿直连兜底）。已按任务要求只加可观测性；`ProxyPoolDiagnostics.exhaustedEvents`
  已就绪，将来做「拒绝启动/健康检查降级」只需读这个计数。

---

## 5. B5 — PDF 渲染器改为进程内单例浏览器

### 5.1 改了什么

`apps/api/src/reports/report-pdf.ts`：

- `createReportPdfRenderer(launcher = playwrightChromiumLauncher)` 返回 `{ render, close }`：
  - **懒加载单例**：第一次渲染才 launch，之后复用同一个 `Browser` + 同一个 `Page`
    （`page.setContent` 会替换内容，PDF 输出等价）；
  - **串行化**：单个 page 不能并发 `setContent/pdf`，用 promise 链排队；
  - **失败自愈**：launch 失败 → 清空缓存的 promise（下次重试，不会缓存 rejection）；
    `setContent/pdf` 失败 → 只丢弃 page、保留 browser；
  - `close()` 幂等，关闭并允许下次重新 launch。
- `renderReportPdf`（导出给 `routes/reports.ts` 的默认渲染器）签名**不变**；
  新增 `closeSharedReportBrowser()` 供 shutdown/测试；模块加载时注册
  `process.once("exit", () => void close())`（`Browser.close()` 只需被发起，Playwright 也会在父进程
  退出时杀掉子进程）。
- 注入面：`ReportPdfLauncher` / `ReportPdfBrowser` / `ReportPdfPage` 是**结构化最小接口**，
  Playwright 的 `chromium`/`Browser`/`Page` 天然满足，测试用 fake 即可，不需要真的 Chromium。
- **与采集浏览器隔离**：本渲染器用 `playwright.chromium` 直接 launch，完全不碰
  `amazon/browser.ts` 的 `createBrowserPool()`（采集浏览器要过代理/CAPTCHA/风控，职责不同）。

### 5.2 测试

`apps/api/src/reports/report-pdf-renderer.test.ts`（6 用例）：

- `launches Chromium once for two consecutive renders and reuses the page`（launch=1、page=1、pdf=2）
- `closes the shared browser on request and relaunches on the next render`（close=1，之后 launch=2）
- `does not launch a browser when close() runs before the first render`
- `retries the launch after a failed first launch instead of caching the rejection`
- `reuses the browser but replaces the page after a failed render`（launch=1、page=2）
- `keeps an escaped pipe inside one cell and strips the escaping backslash`（B2 的表格断言）

**红 → 绿**（把 `browser()` 改成每次 `launcher.launch()`，即等价「每请求 launch 一次」）：

```
$ npx vitest run src/reports/report-pdf-renderer.test.ts
     Tests  2 failed | 4 passed (6)
  · closes the shared browser on request and relaunches on the next render
    AssertionError: expected +0 to be 1
  · reuses the browser but replaces the page after a failed render
    AssertionError: expected 2 to be 1
# 恢复后 6/6 绿
```

### 5.3 退出与可注入性（lead 追问确认）

- **可注入**：`registerReportRoutes(app, store, { reportPdfRenderer })` 的默认值仍是 `renderReportPdf`
  （`routes/reports.ts`：`options.reportPdfRenderer ?? renderReportPdf`），既有测试
  `daily-report-archive.test.ts` / `period-report-archive.test.ts` 都注入了假渲染器来打
  `/api/reports/{daily,period}.pdf`，说明注入通道**在测试里被真实覆盖**；本轮新增的
  `createReportPdfRenderer(launcher)` 让「单例复用」本身也能用 fake launcher 测（不需要真 Chromium）。
- **进程退出**：`report-pdf.ts` 模块自身注册 `process.once("exit", () => void defaultRenderer.close())`，
  并导出 `closeSharedReportBrowser(): Promise<void>` 供 shutdown 钩子/测试显式关闭。
  调用方：**无需调用**——退出钩子会自动发起 `browser.close()`；`closeSharedReportBrowser()`
  是给 `apps/api/src/index.ts` graceful shutdown 预留的显式入口（该文件不在本轮白名单，未接线）。
  不会遗留 Chromium 子进程：`browser.close()` 会 kill 子进程，Playwright 也在父进程退出时清理；
  `close()` 幂等，`exit` 处理器里不 await（退出阶段只能同步发起）。
- **不会挂住测试**：默认渲染器只在真有 `/api/reports/*.pdf` 请求且未注入渲染器时才 launch；
  现有 PDF 路由测试全部注入假渲染器，所以单测进程里**从未启动过 Chromium**（全量 184 文件绿可证）。

---

## 6. B6 — `trust proxy` opt-in

### 6.1 改了什么

`apps/api/src/server.ts`：

- 新增 `resolveTrustProxySetting(raw)` + 在 `createApiApp()` 顶部
  `app.set("trust proxy", resolveTrustProxySetting(options.trustProxy ?? process.env.TRUST_PROXY))`。
- 新增 `ApiAppOptions.trustProxy?: string`（测试/嵌入方注入，优先级高于 env）。

### 6.2 用法（`.env.example` 不归我改，写在这里）

默认（不设置）= **false**，即改造前行为：`req.ip` 取 socket 地址。
**只有当 API 部署在可信反向代理之后**才需要打开，否则任何客户端都能伪造 `X-Forwarded-For`
绕过三个限速器（`apiLimiter` 200/min、`loginLimiter` 10/15min、`bootstrapLimiter` 5/15min）。

| `TRUST_PROXY` | 含义 |
| --- | --- |
| 不设置 / `0` / `false` / `off` / `no` | 关闭（默认） |
| `true` / `on` / `yes` | 信任 **1 跳**（等价于 `1`；不用 Express 的 `true`，那等于信任任意 `X-Forwarded-For`） |
| `1` … `10` | 信任 N 跳（N 层反代） |
| 其它（`loopback`、`10.0.0.0/8`、`11`、`0.5` …） | **启动即抛错**（fail fast，避免静默把限速算错） |

例：`nginx → node` 单层反代：`TRUST_PROXY=1`；`CDN → nginx → node`：`TRUST_PROXY=2`。

### 6.3 测试

`apps/api/src/server-trust-proxy.test.ts`（23 用例）：

- `resolveTrustProxySetting` 参数化：13 个合法映射（含 `""`/`" no "`/`"  2  "`）+ 6 个非法值抛错
- `stays off by default so X-Forwarded-For cannot spoof the rate-limit identity`
  → `app.get("trust proxy") === false`，且带 `X-Forwarded-For: 203.0.113.7` 时 `req.ip` **不是**该值
- `honours one trusted hop when TRUST_PROXY=1` → `app.get("trust proxy") === 1` 且 `req.ip === "203.0.113.7"`
- `accepts a hop count in the option (highest precedence)`
- `fails fast on an unsupported value instead of silently mis-scoping the limiters`

---

## 7. B7 — 只报告（未改代码）

1. `apps/web/src/composables/useCompetitorActions.ts`：属 web 域，**本轮未动**（另一个任务在改 web）。
2. `apps/api/src/routes/competitors.ts` **同类死代码 1 处**：`export type CompetitorListPayloadItem`
   （`competitors.ts:77`）在仓库内**零 import**（api 内部只用函数 `toCompetitorListPayload` 的返回类型推断，
   web 不共享 api 类型）。建议去掉 `export` 或直接内联——属 P3，本轮只记录。
3. **`GET /api/users` 未要求 `manage_users`**（lead 点名确认，按指示只报不改）：
   `routes/auth.ts` 是 `app.get("/api/users", requireAuth(), …)`，只要求登录 → **任何角色**
   （含 `viewer`/`developer`）都能列出本 org 的全部用户（id/username/role/orgId）。
   中间件对 GET 不做能力校验（`requiresBusinessCapability()` 只对 `/open` 与 4 个报告下载返回 true），
   所以这是设计现状而非回归。建议：把 `/api/users` 加入 GET 白名单例外（或 handler 内
   `hasBusinessCapability(role,"manage_users")` 判 403）——⚠️ 注意 web 的用户管理页可能依赖
   非 admin 角色渲染用户下拉框，改之前需要核对前端调用点 → 留给 lead 决策。

---

## 8. B8 — `sessionOrganizationId()` 的 `?? 1` fail-open

### 8.1 改了什么

- 新增 `apps/api/src/routes/session-scope.ts`：
  - `requireSessionContext(request): SessionContext` —— 无 session 抛 `{ statusCode: 401 }`
  - `requireSessionOrganizationId(request): number` —— `requireSessionContext(request).organization.id`
  - **没有任何 `?? 1` 兜底**。
- 删除 6 份复制的 helper，43 处调用点全部换成 `requireSessionOrganizationId`；
  `competitors.ts` 里还另有一份 `requireSessionContext`（本来就抛 401，只是重复实现）→ 一并改用共享实现；
  `routes/reports.ts` 的同名私有 helper（15 处调用）也改为共享实现，全仓只剩一份实现。

### 8.2 6 个调用点清单与替换结果

| 文件 | 原 helper | 调用点数 | 替换后 |
| --- | --- | --- | --- |
| `routes/brand-playbooks.ts` | `ctx?.organization.id ?? 1`（L37-40） | 1 | `requireSessionOrganizationId`，删除 helper，import |
| `routes/categories.ts` | `ctx?.organization.id ?? 1`（L214-217） | 10 | 同上 |
| `routes/insights.ts` | `ctx?.organization.id ?? 1`（L209-212） | 11 | 同上 |
| `routes/notifications.ts` | `…?.organization.id ?? 1`（L75-77） | 6 | 同上 |
| `routes/operations.ts` | `…?.organization.id ?? 1`（L78-80） | 8 | 同上 |
| `routes/competitors.ts` | `…?.organization.id ?? 1`（L167-172）+ 重复 `requireSessionContext`（L158-165） | 7（+10 处 `requireSessionContext`） | 同上，两个 helper 都删除，改用共享实现 |
| `routes/reports.ts`（顺带） | 重复 `requireSessionContext`（L253-259） | 0（15 处 `requireSessionContext`） | 改用共享实现 |
| **合计** | | **43** 处 org 取用 + 25 处 ctx 取用 | 全仓仅 `routes/session-scope.ts` 一份实现 |

安全性核对：这些 handler 全部挂在 `/api/*`，前面一定跑 `sessionLoader` + 鉴权中间件，
**有 session 的请求行为不变**；唯一变化是「没有 session 时」不再静默用 org 1。

> 顺带收益（lead 点名记录）：`routes/reports.ts` 里还有一份同名私有 `requireSessionContext`
> （15 处调用，本来就抛 401、没有 fail-open），本轮一并并入 `routes/session-scope.ts`——
> 现在**全仓只有一份**「从 request 取 session/org」的实现，任何人再想加 `?? 1` 兜底都只有一处可改、
> 也只需 review 一处。

### 8.3 测试

`apps/api/src/routes/session-scope.test.ts`（6 用例）：

- `rejects a request without a session with a 401 instead of defaulting to org 1`
- `returns the organization of an authenticated request`
- `does not fall back to organization 1 when the session organization id is 0`（0 不被当成「缺失」）
- `answers 401 for the routes that used the '?? 1' fallback`（10 条真实路由匿名请求 → 401 + body `{message:"Unauthorized"}`）
- `still serves the same routes to a signed-in user`（登录后 5 条路由 200）
- `rejects an anonymous write before the handler runs`（匿名 `POST /api/notifications/schedules` → 401，不再 201）

**红 → 绿**：

```
# 红：把 requireSessionOrganizationId 改回 `?? 1`
$ npx vitest run src/routes/session-scope.test.ts
     Tests  3 failed | 3 passed (6)
  · rejects a request without a session with a 401 instead of defaulting to org 1
    AssertionError: expected [Function] to throw an error
  · answers 401 for the routes that used the `?? 1` fallback
    AssertionError: /api/categories must require a session: expected 200 to be 401
  · rejects an anonymous write before the handler runs
    AssertionError: expected 201 to be 401
# 绿：恢复后 6/6
```

### 8.4 连带修正 5 个「假通过」测试（越界但必要，逐个说明为什么之前是假通过）

`NODE_ENV=test` 下中间件放行匿名请求，因此这些测试一直**匿名**调组织级路由、靠 `?? 1` 读到/写到
org 1，断言只看响应体内容，**从来没有验证过「只有本 org 的登录用户能访问」**——这正是 B8 要消灭的
「假通过」。改法一律是「真实登录后请求」（不放松任何断言，只补身份）：

| 文件 | 位置 | 之前为什么假通过 | 改法 |
| --- | --- | --- | --- |
| `apps/api/src/notification.test.ts`（`src/` 根，越界） | 「creates a daily notification schedule, sends it manually, and stores send logs」 | 匿名 `POST /api/notifications/schedules` 靠 `?? 1` 拿到 **201**，之后 `GET /api/notifications/logs` 也匿名读同一 org 1 的日志；测试实际证明的是「匿名也能用」 | 改用 `request.agent(app)` + `POST /api/auth/login`（admin/admin123），4 处 `request(app)` → `api` |
| `apps/api/src/routes/brand-playbooks.test.ts`（白名单内） | 2 个用例 | 匿名 `GET /api/brand-playbooks` 靠 `?? 1` 拿 **200**，`categoryId=abc` 的 400 也是在匿名下断言 | 抽出 `signedInApi(app)` 辅助函数，两个用例登录后请求 |
| `apps/api/src/routes/insights.test.ts`（白名单内） | 「returns product price history for an ASIN and validates query input」 | 同一文件其它用例已登录，只有这条匿名打 `/api/product-price-history` | 该用例内 `request.agent` + 登录后请求 |
| `apps/api/src/category-intelligence.test.ts`（`src/` 根，越界） | 「exposes category monitor, collection, detail, signal, and open-link API routes」 | 拿到了 `login` 响应却**从未把 cookie 带在请求上**，10 处组织级读写全靠 org 1；`/api/products/:asin/activity-calendar` 与 `/open` 两处才带 cookie | 声明 `sessionCookie`，给 10 处缺失 cookie 的请求补 `.set("Cookie", sessionCookie)` |
| `apps/api/src/server.test.ts`（`src/` 根，越界） | 「starts empty, accepts keyword configuration…」+「queue routing … job status via API」 | 同一用例里部分请求带 cookie、部分不带（`/api/competitors`、`/api/bsr/*`、`/api/action-insights`、`/api/collect/jobs*` 都不带），依赖 org 1 兜底 | 复用 `login` 的 cookie（新增 `sessionCookie` 常量）补齐缺失的请求；queue 用例改用已有的 `api` agent |

> 说明：这 5 个文件里 3 个不在我的白名单（`src/` 根目录），但**不改就会红**，而且改动只是「补登录」，
> 没有改动任何业务断言。全量测试的第一次运行正是靠这 5 个失败用例把它们找出来的（见 §10 的两轮数字）。

---

## 9. 遗留项 / 风险（交 lead 决策）

1. **Agent / Agent-OS 31 个写端点仍只有 admin\|operator**：原 review P2-1 建议归入 `manage_workflow`
   （manager / ads_operator / product_researcher 可写），这是**放宽**，本轮按「角色集合不变」的要求
   只显式化未放宽。现在改动点很集中：`EXPLICIT_ADMIN_OPERATOR_RULES` 里 agent / agent-os 那 31 行
   改 `policy` 即可，且有 48 条 role-set 冻结测试会告诉你影响面。
2. **`GET /api/users` 仍只要登录**（§7 第 3 条）。
3. **shared 包的 Markdown 报告未转义**（§2.3）：`packages/shared/src/markdown-reports.ts` 的
   关键词/类目日报直接插值标题与信号内容，是本次 B2 唯一没覆盖的入口。
4. **代理池耗尽仍直连**（§4.3）：只加了可观测性，未改失败语义。
5. **trust proxy 默认关**：反代部署若忘记设置 `TRUST_PROXY`，登录限速仍是全站一个桶——
   本轮只提供开关与文档，部署侧必须显式配。
6. **过程事故（已由 lead 恢复，记录备查）**：本轮 B8 早期用 PowerShell 批量改写
   `routes/{brand-playbooks,categories,insights,notifications,operations,competitors}.ts` 时，
   `Get-Content`（返回行数组）+ `Set-Content -NoNewline` 把 6 个文件压成单行并造成少量中文字符
   编码损坏。lead 已用 `git checkout HEAD` + `apps/api/dist/routes/*.js`（21:16 构建）作 oracle
   全部恢复，本报告里的改动是在恢复后的文件上**逐个 `edit`** 重做的。

---

## 10. 验证结果

| 命令 | 结果 |
| --- | --- |
| `cd apps/api && npx tsc --noEmit` | **通过（exit 0）** |
| `npm --workspace @amazon-monitor/api run test:unit` | **全绿：`Test Files 184 passed (184)` / `Tests 1525 passed (1525)`**（改造前基线 173 文件 / 1258 用例；本轮 +11 文件 / +267 用例：7 个新测试文件 + `business-request-authorization.test.ts` 28→210 + 5 个「假通过」测试补登录后仍有新增）<br>过程：第 1 轮 181 passed / 3 failed（4 用例，全部是 §8.4 的假通过测试）→ 修完 → 第 2 轮 **184/184 全绿** |
| `npm run verify:openapi-routes` | **ok:true**：`routeCount 294` + `directEndpointCount 5` = `openApiCount 299`，`missingRoutes []`、`undocumentedOpenApi []`、`duplicateRoutes []`（未新增/删除端点） |
| `npm run test:openapi-routes` | **4/4 通过** |
| 单文件红→绿 | B1: 2 failed→210 passed；B2: 5 failed→7 passed；B5: 2 failed→6 passed；B8: 3 failed→6 passed（证据见各节） |
| 新增/改动测试文件 | `business-request-authorization.test.ts`(28→210)、`routes/session-scope.test.ts`(新 6)、`reports/markdown-text.test.ts`(新 7)、`reports/report-pdf-renderer.test.ts`(新 6)、`notifications/redact-target.test.ts`(新 9)、`amazon/proxy-pool-diagnostics.test.ts`(新 5)、`server-trust-proxy.test.ts`(新 23)、`routes/collectors.test.ts`(改 1 用例断言)、`notification.test.ts` + `routes/brand-playbooks.test.ts`(改为真实登录) |

## 11. 改动文件清单

| 文件 | 改动 |
| --- | --- |
| `apps/api/src/business-request-authorization.ts` | +显式策略表（48 端点 / 11 域）+ `resolveBusinessAuthorization` + fail-closed 兜底 + 限频 warn |
| `apps/api/src/business-request-authorization.test.ts` | 28 → 210 用例（48 条 role-set 冻结 + 128 条全路由分类 + fail-closed） |
| `apps/api/src/routes/session-scope.ts` | 新增：`requireSessionContext` / `requireSessionOrganizationId` |
| `apps/api/src/routes/session-scope.test.ts` | 新增（6） |
| `apps/api/src/routes/{brand-playbooks,categories,insights,notifications,operations,competitors}.ts` | 删除 6 份 `?? 1` helper，43 处调用改用共享实现（competitors 另删重复 `requireSessionContext`） |
| `apps/api/src/routes/reports.ts` | 私有 `requireSessionContext` 改用共享实现 |
| `apps/api/src/routes/collectors.ts` | `/api/collectors/browser-pool` 追加 `proxy` 诊断字段 |
| `apps/api/src/routes/collectors.test.ts` | 响应断言同步（+`proxy`） |
| `apps/api/src/routes/brand-playbooks.test.ts` | 两用例改为登录后请求（B8 连带） |
| `apps/api/src/routes/insights.test.ts` | 价格历史用例改为登录后请求（B8 连带） |
| `apps/api/src/category-intelligence.test.ts` | 路由用例补齐登录 cookie（B8 连带） |
| `apps/api/src/server.test.ts` | 两用例补齐登录 cookie / 改用 agent（B8 连带） |
| `apps/api/src/server.ts` | `resolveTrustProxySetting` + `app.set("trust proxy", …)` + `ApiAppOptions.trustProxy` |
| `apps/api/src/server-trust-proxy.test.ts` | 新增（23） |
| `apps/api/src/reports/markdown-text.ts` | 新增：`escapeMarkdownText` / `escapeMarkdownTextOr` |
| `apps/api/src/reports/markdown-text.test.ts` | 新增（7） |
| `apps/api/src/reports/{daily-workflow-report,period-workflow-report-formatter,insight-report,period-insight-report}.ts` | 采集数据接入转义 |
| `apps/api/src/reports/report-pdf.ts` | 单例浏览器 + 可注入 launcher + 表格 `\|` 切格 + 行内反转义 |
| `apps/api/src/reports/report-pdf-renderer.test.ts` | 新增（6） |
| `apps/api/src/notifications/redact-target.ts` | 新增：webhook target 脱敏 |
| `apps/api/src/notifications/redact-target.test.ts` | 新增（9） |
| `apps/api/src/notifier.ts` | 写发送日志前脱敏（1 行 + 1 import，越界已说明） |
| `apps/api/src/amazon/proxy-pool.ts` | 耗尽计数 + 限频 warn + `getDiagnostics()` |
| `apps/api/src/amazon/proxy-pool-diagnostics.test.ts` | 新增（5） |
| `apps/api/src/notification.test.ts` | 改真实登录（B8 连带，越界已说明） |
