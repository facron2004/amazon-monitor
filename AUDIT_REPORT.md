# Amazon 关键词竞品价格与排名监控系统 — 全面审计报告

**日期**：2026-11-26
**范围**：5 个维度（后端架构 / 前端架构 / 采集域逻辑 / shared 与测试质量 / 安全与配置）
**版本**：1.4.0 · 分支 `amazon-monitor`

## 审计方法说明

本次审计原计划用 5 个并行子代理分维度执行，但全部因模型队列故障失败（0 工具调用返回）。
改由主代理直接执行：静态扫描（Grep/Read）+ 真实数据库取证 + 浏览器运行时验证。
所有结论均有 `file:line` 证据或实测输出支撑，未采用推测性判断。

## 总体评分

| 维度 | 评分 | 说明 |
|------|------|------|
| 后端架构 | 9/10 | 273 路由全部有 OpenAPI 覆盖；Store 分层清晰；分页/事务/参数化查询规范落实彻底 |
| 前端架构 | 8/10 | 零 `any`、31 个 Pinia store 职责清楚；但入口 CSS 超预算、样式存在跨文件重复定义 |
| 采集域逻辑 | 9/10 | 资源清理、重试分类、多市场解析、限流与反爬守卫完备；核心并发原语此前缺测试 |
| shared 与测试质量 | 9/10 | 264 文件 / 1603 用例全绿；依赖方向正确；弱断言仅 16 处 |
| 安全与配置 | 9/10 | helmet CSP + CORS 白名单 + 会话强制鉴权 + 分级限流 + webhook 域名白名单 |

## 关键结论

- **未发现 P0 级问题**（无安全漏洞、无数据丢失风险、无鉴权绕过）。
- 发现 **1 项 P1**、**4 项 P2**、**2 项 P3**；P1、全部 P2、P3-1 及 P3-2 的死样式部分均已修复并验证。
- 上一轮 46 项审计发现确认已全部修复，本次未重复报告。

### 实测确认的优点（应予保留）

| 项目 | 证据 |
|------|------|
| 零 `any` | api 与 web 非测试代码中 `: any` / `as any` / `<any>` 命中数均为 **0** |
| SQL 全参数化 | 37 处模板插值全部来自内部联合类型表名或 `buildWhere` 片段，无用户输入拼接 |
| 分页 clamp 全覆盖 | 所有含 `LIMIT ? OFFSET ?` 的 store 文件均使用 `clampLimit`，无遗漏 |
| 鉴权强制 | `server.ts:193-228` 会话中间件；旧进程级 API key 显式忽略并告警（`server.ts:189-191`） |
| 安全头 | `server.ts:80-103` helmet CSP，`frameAncestors: none`、`objectSrc: none`、`scriptSrc: self` |
| SSRF 防护 | `notifications/senders.ts:224-236` 强制 HTTPS + Feishu 域名白名单 |
| 采集资源清理 | search/detail/review/bestseller 四个采集器均在 `finally` 中 `closeBrowser` |
| 日文评分解析 | 实测 `parseRating("5つ星のうち4.3")` → **4.3**（旧文档所述的返回 5 已不成立） |
| 索引覆盖 | 240 个索引；热点查询走索引扫描；freelist 比率 0.0003 |
| 运行时修剪 | `store/runtime-pruner.ts` 对队列终态行/任务日志/心跳做有界保留 |
| Worker 队列 | `queue-store.ts:155-207` BEGIN IMMEDIATE + NOT EXISTS 去重 + 条件 UPDATE 竞态检查 + ROLLBACK；`worker.ts:202` 租约过期回收定时器 |
| Desktop 壳层 | `browser-security.ts:3-11` contextIsolation/sandbox/webSecurity 全开、nodeIntegration 关闭，`desktop.test.ts:125` 有断言；权限请求一律拒绝（`main.ts:177`） |

## 改进项

### P1 — 高（立即修复）

**P1-1：首屏 CSS 超出打包预算，`npm run verify` 失败** ✅ 已修复
- 文件：`apps/web/src/main.ts:20`、`apps/web/src/styles/tasks.css`
- 问题：`main.ts` 急切加载 17 个 CSS，其中 `tasks.css`（10,320 字节）是 TasksView 专属样式，
  却在每个页面都下载。实测首屏 CSS **168,074 字节 > 预算 163,840**，`verify-web-bundle.mjs` 抛错。
- 归属取证：`tasks.css` 的 43 个类全部只被 `TasksView.vue` 与 `components/tasks/*` 使用；
  其他全局样式文件无任何 `.task-*` / `.team-performance*` 选择器，故搬移不改变层叠结果。
- 修复：从 `main.ts` 移除该 import，改为在 `TasksView.vue` 顶部导入，随视图 chunk 懒加载。
- 验证：首屏 CSS 降至 **160,056 字节**（省 8,018），闸门 `ok: true`；
  生产构建中入口 CSS 已无 `task-card`，改由独立 `TasksView-*.css` 承载；
  浏览器实测加载 TasksView 前 `.task-card`/`.team-performance` 规则不存在、加载后出现，
  全局原语 `.ap-toolbar`/`.overview-shell` 前后均在。

### P2 — 中（本迭代修复）

**P2-1：`manualChunks` 强制合并 echarts，抵消了按视图拆分的收益** ✅ 已修复
- 文件：`apps/web/vite.config.ts`（原 `build.rollupOptions.output.manualChunks`）
- 问题：三个图表运行时（`echartsRuntime` / `keywordChartRuntime` / `competitorTrendChartRuntime`）
  各自只 `use()` 所需组件且都是动态 import，但 `manualChunks` 把所有 `node_modules/echarts`
  塞进同一个 565,380 字节 chunk，导致只需折线图的视图也被迫下载 PieChart/MarkPoint/Title。
- 修复：移除该 blanket 规则，交由打包器自然拆分。
- 验证：共享核心 `installCanvasRenderer` 519,729 字节 +
  `keywordChartRuntime` 222 / `competitorTrendChartRuntime` 186 / `echartsRuntime` 25,879 字节。
  关键词与竞品趋势视图各省约 **45KB**，行动中心省约 **20KB**；首屏 JS 仅 +57 字节，闸门仍 `ok: true`。
  浏览器实测三个运行时均能初始化并渲染出 canvas，无新增控制台错误。

**P2-2：`runLimitedConcurrency` 递归链 + 核心原语零测试** ✅ 已修复
- 文件：`apps/api/src/amazon/concurrency.ts:10-18`
- 问题：`await runNext()` 自递归使每个 worker 通道维持 O(N) 个挂起异步帧（N 为待办项数），
  而非 O(concurrency)。该原语被 4 处流水线调用（detail-collector ×2、bestseller-collector-support、
  category-pipeline、pipeline），且**无对应测试文件**。
- 修复：改为 `while` 循环，语义与游标语义完全不变；新增 `concurrency.test.ts` 9 个用例，
  覆盖顺序保持、并发上限、索引传递、空输入、非正/小数并发钳制、worker 数不超过项数、
  异常传播、单通道阻塞时另一通道排空队列、以及 20,000 项大队列。
- 验证：9/9 通过；`tsc --noEmit` 零错误。

**P2-3：旧 operations 层覆盖密度令牌，`.overview-shell` / `.overview-command-grid` 重复定义** ✅ 已修复
- 文件：`apps/web/src/styles/operations-apple.css:258`、`:376`（已删除）；
  重复定义另见 `dashboard.css:260`、`dashboard.css:732`、`operations-workspace-v2.css:190`、
  `overview-workspace.css:4`
- 问题：`.overview-shell` 在 4 个全局样式文件中共 5 处定义、`.overview-command-grid` 3 处，
  靠 import 顺序决定胜负。`main.ts` 中 `operations-apple.css`(19) 晚于 `overview-workspace.css`(16) 加载，
  其硬编码 `gap: 20px` 与 `minmax(280px, 0.32fr)` 完全遮蔽了后者用密度令牌
  `var(--density-panel-gap)`（=10px）与 `0.3fr` 表达的紧凑意图——该文件的这两个选择器实际从未生效。
- 取证修正：静态推断曾误判 `gap: 20px` 位于 `@media (min-width: 1181px)` 内；
  浏览器实测在 1036px 视口下仍为 20px，据此复核确认该媒体块在 235 行即闭合，规则是全局的。
- 修复：删除 `operations-apple.css` 中这两条过期基础规则，让 `overview-workspace.css` 成为唯一归属。
  各文件 ≤1180px 的响应式覆盖一致收敛为 `1fr`，不受影响。
- 验证：浏览器计算样式实测——1036px 视口 `shellGap`/`gridGap` 由 20px → **10px**；
  1440px 视口同为 **10px**，列宽 `1100px 330px`（即 0.3fr 意图比例）；
  `display:flex`、`padding:0` 等结构属性保持不变。令牌闸门 `--update` 重新对齐行号后恢复绿灯
  （色值总数仍为 170，无新增债务）。

**P2-4：Desktop 外部 URL 重定向递归无跳数上限，且该分支零测试** ✅ 已修复
- 文件：`apps/desktop/src/browser-security.ts:31-58`（原实现）
- 问题：`resolveExternalUrl` 在处理 renderer 的 `/open`、`/link` 跳转时自递归
  （原第 43 行 `return resolveExternalUrl(location, rendererOrigin)`），没有跳数上限。
  重定向环会持续递归并每跳发起一次 `fetch`，直到栈溢出被 catch 吞掉——期间已产生大量请求。
  协议白名单本身是正确的（仅放行 http/https，阻断 `file:`、`javascript:`），
  但现有 4 个用例只覆盖协议白名单，**重定向分支完全没有测试**。
- 修复：改为最多 5 跳的有界循环，保留原有全部语义（同源非跳转路径返回 null、
  外部 http/https 返回 href、其他协议返回 null、fetch 异常返回 null）。
- 验证：新增 5 个用例覆盖正常跳转、非跳转同源 URL 不触发 fetch、重定向环恰好 5 次后返回 null、
  跳转到 `file:` 被拒、无 location 头返回 null。desktop 套件 37 → **42 用例全通过**，`tsc --noEmit` 零错误。

### P3 — 低（择机修复）

**P3-1：AGENTS.md 存在过期事实** ✅ 已修复
- 文件：`AGENTS.md:124`（已删除）、`AGENTS.md:10`（已更新）
- 问题：`parseRating` 日文格式"已知限制"实测已不成立（返回 4.3，且 `parser-utils.test.ts:212`
  已有回归测试）；测试规模仍写"35 个文件，333 个用例"，实际为 264 文件 / 1603 用例。
- 修复：删除过期的 parseRating 限制条目；测试规模更新为实测数字。

**P3-2：设计令牌债务与死样式** ✅ 死样式已清理 / ⬜ 存量色值待迁移
- 文件：`apps/web/src/styles/auth.css`、`scripts/web-token-baseline.json`
- 问题：`auth.css` 22,493 字节中混入了大量与登录无关的旧设计遗留规则
  （`intel-story-*`、`focus-queue-*`、`signal-feed-*`、`brand-pressure-*` 等），
  全仓库 1,116 个源文件中无任何引用；另有 170 处硬编码色值存量基线。
- 关键取证：静态"无引用"判定会误删动态类名。`tone-brand` 等 8 个类虽无字面引用，
  实际由 `ActionImpactSnapshotPanel.vue:37` 的 `` :class="`tone-${row.tone}`" `` 生成，
  必须保留。据此从 71 个候选中筛出 63 个真正可删类。
- 修复：以brace 感知解析逐规则移除「选择器中全部类名均已死」的规则，
  并强制不变量——每个活类的规则条数在删除前后必须完全相等（41 个活类全部通过）。
  共移除 7,899 字节，`auth.css` 降至 14,594 字节；硬编码色值 **170 → 169**（真实减少一处）。
- 验证：登录页 19 个元素的计算样式指纹（display/padding/gap/background/borderRadius/width/color/fontSize）
  清理前后**逐字段完全一致**；令牌闸门恢复绿灯。
- 遗留：其余 169 处基线色值需按视图分批迁移到 `var(--apple-*)`，属长期设计债。

## 修复路线图

| 阶段 | 条目 | 状态 |
|------|------|------|
| 阶段 1：P1 | P1-1 | ✅ 已修复并验证 |
| 阶段 2：P2 | P2-1、P2-2、P2-3、P2-4 | ✅ 已修复并验证 |
| 阶段 3：P3 | P3-1 | ✅ 已修复 |
| 阶段 3：P3 | P3-2 | ✅ 死样式已清理；⬜ 169 处存量色值待长期迁移 |

## 验证记录

| 检查项 | 结果 |
|--------|------|
| `tsc --noEmit`（api） | 通过，零错误 |
| `vue-tsc --noEmit`（web） | 通过，零错误 |
| `tsc -p tsconfig.scripts.json` | 通过，零错误 |
| 全量单测（5 个 workspace） | 264 文件 / 1608 用例通过 |
| `verify:web-tokens` | 通过；硬编码色值 170 → 169 |
| `verify:openapi-routes` | 通过，273 路由 / 278 端点，零缺口 |
| `verify-web-bundle` | 通过（修复前失败：CSS 168,074 > 163,840） |
| SQLite 存储健康 | `ok: true`，WAL 模式，freelist 比率 0.0003 |
| 浏览器运行时 | 样式懒加载 wiring 正确；三个图表运行时渲染正常；overview 密度令牌在 1036px 与 1440px 下均生效；登录页 19 元素计算样式指纹清理前后全等；唯一控制台错误为未登录时 `/api/auth/me` 的 401（预期） |

### 验证局限

数据库中有 4 个账号但无可用凭据，未能登录进入鉴权后的任务视图做像素级视觉回归。
样式搬移的正确性由「类归属取证 + 生产构建 chunk 归属 + 浏览器运行时规则注入」三重证据支撑，
但未替代登录后的实际视觉确认。