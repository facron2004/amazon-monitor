# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> 版本号维护规则（monorepo,统一递增）：
> - 全部 `package.json`（根 / `apps/web` / `apps/api` / `packages/shared`）同步 bump
> - 内部依赖版本（`apps/web`、`apps/api` 里 `@amazon-monitor/shared` 的版本字符串）同步更新
> - `apps/web/src/constants/version.ts` 更新 `VERSION_RELEASE_DATE`
> - 顶部追加新版本小节 + 本次改动条目
> - 类型:`feat:` / `fix:` / `refactor:` / `chore:` / `docs:` / `perf:`

---

## [Unreleased]

## [1.5.0] - 2026-11-30

### Added

- **侧栏账号区块**：登录用户显示名 + 角色标签 + 退出登录入口（`sessionStore.logout()` 此前无任何 UI 调用，共享工作站无法切换账号）。
- **采集器并发重构**：详情页采集改为 per-lane worker 模型（`runLimitedConcurrency` 传递 lane 标识，新增 `detail-page-workers`），同一 lane 固定浏览器上下文，降低风控触发；补齐 store 层测试（category-price / category-snapshot / competitor / keyword-snapshot / review-guards）。

- **侧栏账号区块**：登录用户显示名 + 角色标签 + 退出登录入口（`sessionStore.logout()` 此前无任何 UI 调用，共享工作站无法切换账号）。

### Fixed

- **采集错误文案净化**：总览新鲜度徽章 / 采集中心失败横幅 / 评论 VOC 状态卡 / 采集任务与日志表的 Playwright 原始错误（含 ANSI 转义符、调用栈、本地截图路径）改为清晰的首因摘要。
- **采集任务队列表分页与搜索**：任务队列增加 50 条/页分页（此前全量渲染历史队列）；搜索"任务 ID、目标或错误"现在真正匹配目标名称（关键词文本 / 类目名 / SKU），修复了此前只能匹配数字 ID 导致搜不到任何任务的问题。
- **权限拒绝提示本地化**：403 响应改为中文角色指引（"当前账号为只读角色……请切换到运营或管理员账号"），不再透出英文 "Forbidden: role cannot modify this business domain"。
- **AI 任务描述标签本地化**：Agent 生成任务的描述字段（原因 / 风险 / 置信度 / 依据）由英文标签改为中文。
- **初始包体积回归**：确认弹窗的 ElMessageBox 改为懒加载（此前把 Element Plus 及其依赖拖进每个登录用户的初始包），初始 JS 389KB → 278KB、初始 CSS 163KB → 119KB，`verify:web-bundle` 重新通过。
- **全站无障碍 100**：修复所有视图的 WCAG 对比度（小字 tertiary/quaternary → secondary、绿色 / 青色 / 蓝色文字 token 加深）、进度条可访问名称（25 处）、筛选控件 aria-label（40+ 处）、标题层级、表格溢出与行高密度；全部视图 Lighthouse Accessibility 与 Best Practices 达 100。
- **查询性能**：`insight_events` 增加复合索引 `(status, review_due_date)`（复盘到期队列 71ms → 1.1ms）、品牌矩阵增加日期前置索引（全表扫描 → 索引查找）。
- **采集失败截图保留策略**：`data/collector-screenshots/` 增加 14 天保留期修剪（挂 runtime-pruner），修复磁盘随失败采集无限膨胀。
- **复盘自动评估结论中文化**：`review-evaluator` 写入 `userNote` 的自动复盘结论与各分支原因（评分回升 / Listing 回退 / 品牌矩阵持续等约 30 条）由英文翻译为中文。
- **类目差异表密度回归**：黑五等促销密集期每行可达 5 个变化类型标签，全量渲染把行撑到 71px（预算 52px）且标签溢出单元格——标签最多展示 3 个（余量折叠为 +N，悬停显示完整清单）、商品格对齐全站 28px 缩略图、去除冗余品牌行与 small 外边距后行高回到 46px。

### Changed

- **服务文案全面中文化**：竞品 / 列表健康 / 评论 VOC / 利润 / 库存 / 广告 / 每日运营 / 报告撰写等 13 个后端服务的用户可见建议 / 原因 / 风险 / 影响文案（约 250 条）与通知邮件简报（约 85 条）由英文翻译为简体中文。
- **通知简报中文版**：竞争情报简报（文本 + HTML 渲染）的章节标题、指标标签、执行摘要改为中文。
- **文档测试计数刷新**：CLAUDE.md / AGENTS.md 的测试规模更新为实测值（266 文件 / 1625 用例）。

## [1.4.0] - 2026-11-21

### Added

- **设计令牌唯一真源**：新增 `apps/web/src/styles/tokens.css`（161 项声明），在 `main.ts` 中**最先**加载；原先分散在 8 个样式文件里的 `:root` 令牌声明（`--ops-*` / `--ops3-*` / `--workspace-*` / `--bg-*` / `--text-*` / `--color-*` 六套家族）收敛到一处，legacy 别名统一在此映射一次。
- **Pro 密度尺度**：新增 15 项 `--density-*` 令牌（表格行高 28px / 带图行 44px、表头 28px、单元格 6px/10px、面板 12px/14px、页面 14px/16px、控件 28px、按钮 26px、图标按钮 24px、侧栏项 26px、状态标签 18px、工具条 36px），并新增 `.ap-page` / `.ap-toolbar` / `.ap-kpi-strip` / `.ap-panel` / `.ap-table` / `.ap-cell--num` / `.ap-cell--stack` / `.ap-pill` / `.ap-empty` 密度原语类。
- **色值闸门**：新增 `npm run verify:web-tokens`（`scripts/check-web-tokens.mjs`）扫描 `apps/web/src/**/*.{vue,css}` 的裸色值，配合 `scripts/web-token-baseline.json` 基线，新增硬编码色值即失败；已挂进 `npm run verify` 链。
- **视觉审计密度预算**：`npm run audit:web-visual` 新增行高 / 面板内边距 / 顶栏高度三项断言，覆盖总览、类目情报、关键词、竞品池、运营行动中心、任务六个重建视图；22 视图全量审计当前为 `overflow=0 contrast=0 density=0`。
- **运行时数据修剪**：新增 `apps/api/src/store/runtime-pruner.ts`，按 task_type 保留队列表终态行、清理任务日志与过期 worker 心跳，挂在 `startServer`（桌面端 `ENABLE_CRON=false` 同样生效），修复长时间运行后切菜单聚合查询变慢。
- **VOC 窗口级聚合**：`review-voc-service` 新增 `ReviewVocWindowStats`，情绪比例、均分与话题改为取整窗口统计而非展示采样，避免被截断的样本被误读为全量。

### Changed

- **界面按 Apple 极简 + Pro 密度重排**：总览去掉 hero 块改为 context strip、9 张经营指标卡合并为单行 KPI 条；类目情报头部收为单行工具条、BSR 看板行高 137px → 49px；关键词新增表单收进抽屉、表格 8 列并成 6 列；竞品池 5 项 KPI 合并为指标条、商品图 52px → 28px、行高 78px → 45px（同屏 7 行 → 13 行）；运营行动中心 4 个头部块合并为工具条 + KPI 条并去重 1 项重复指标、主次列宽改为 1.25 / 0.75；任务页头改单行工具条、看板列头与卡片行高压到 24px。
- **外壳压缩**：顶栏由 94px 两行改为 **36px 单行**，队列 / Worker / 新鲜度状态并入标题区（新鲜度明细收进 tooltip）；侧栏 248px → 216px、项高 37px → 26px；视图容器内边距 24/28px → 14/16px。
- **Element Plus 深度重 skin**：基准字号 13px → 12px、圆角 10px → 6px，表格单元格 5px、输入框 28px、标签 18px、按钮 26px、圆形图标按钮 24px，弹层与抽屉内边距同步压缩；组件库本身不替换。
- **形状与字号收敛**：圆角由 6 档（6/10/14/18/22/28px）收敛为 4 档（6/8/10/12px），字号由 8 档（含 26/28/30/32px 巨型数字）收敛为 6 档（11/12/12.5/13/15/17px）。
- **色值治理**：清理 713 处硬编码色值与 `var(--x, #fallback)` 兜底，全部映射到 `var(--apple-*)`；剩余 170 处历史遗留进入闸门基线，待各视图重排时逐屏清理。
- **VOC 前端工作台**：review VOC / 采集中心 / 复盘证据等前端视图补齐窗口级统计、只读守卫与可访问性反馈。

### Fixed

- **圆形图标按钮越界**：`.el-button` 全局 `padding: 0 10px` 把 Element Plus 圆形按钮撑到 46px，竞品池操作列每行溢出 8px（合计 1183 处），改为 `.el-button.is-circle` 固定 24px 宽高。
- **密度内边距被旧规则压制**：`.compact-scroll td`（特异性 0,1,1）压过裸 `td` 规则，表格行高未按 Pro 尺度下降，已用同特异性覆盖修正。
- **Element Plus 内层输入框被撑高**：全局 `input { min-height: 28px }` 被 select 内层 input 继承，select 涨到 36px 并连带撑高所在行，已让内层 input 交回 wrapper 控制高度。
- **Worker 重启弹黑窗**：`/api/collectors/worker-restart` 通过 `shell: true` 拉起 `cmd.exe`（npm 是 .cmd shim）却没有设 `windowsHide`，Windows 上每次重启 worker 都会弹出一个黑色控制台窗口，并随 worker 存活一直挂着；补上 `windowsHide: true`（映射到 `CREATE_NO_WINDOW`），同时抽出 `workerSpawnOptions()` 并加回归断言。
- **令牌自引用防护**：设计系统契约测试新增两条断言——令牌不得声明为自身（`--apple-label: var(--apple-label)` 会让整套配色静默失效），且色板令牌必须是字面色值。

## [1.3.0] - 2026-11-17

### Added

- **Apple 风格设计体系**：新增 `styles/apple-theme.css` 全局皮肤层（毛玻璃侧栏与顶栏、18px 圆角卡片、发丝线分隔、聚焦环与 reduced-motion 适配），`styles/base.css` 重建为令牌单一真源（中性灰阶、Apple 蓝、连续圆角 6–28px、Apple 缓动）。
- **图表配色单一真源**：新增 `utils/chartTheme.ts`，15 个图表工具模块统一走 `chartPalette` / `chartNeutral` / `chartSurface` / `chartGradient` / `chartTooltipChrome`，清除 157 处硬编码色值与 Tailwind 系渐变阴影，橙色与 CSS 令牌对齐为 `#ff9f0a`。
- **设计系统契约测试**：新增 `styles/appleTheme.test.ts` 与 `utils/chartTheme.test.ts`，锁定令牌值、样式层加载顺序、按钮文字可读性规则、残留类名与图表配色纪律。
- **前端视觉审计工具**：`npm run audit:web-visual` 对库快照起 API、遍历 22 个视图，审计表格单元格溢出与按钮文字对比度（低于 2.5 报警），有发现即退出码 1；`--only <viewKey>` 可单视图复审。

### Changed

- **界面中文化**：利润、库存、Listing 健康、广告工作流、评论 VOC、数据源、规则中心等整屏视图，以及运营行动中心、Agent 运行、采集中心、类目看板等子面板完成汉化；ASIN / BSR / ACOS / Deal / VOC / SOP 与 Agent OS 概念词按领域惯例保留英文。
- **Apple 视觉规范落地**：全局圆角统一为 10 / 14 / 18px 三档，表格、表单、徽章、滚动条、选中态与聚焦环按 Apple 规范重调，Element Plus 组件变量同步覆盖。
- **死代码清理**：删除 `hero-chip`、`topbar-stat*`、`metric-icon`、`metric--*`、`topbar-date` 等 20 余条无组件引用的样式规则。

### Fixed

- **表格布局**：竞品池表格 fixed 布局补齐 7 列显式宽度并设 `min-width: 996px`，BSR 看板首列扩至 88px，操作列按钮间距压到 4px 并扩至 140px，修复列塌陷、文字溢出与圆形图标按钮越界 12px。
- **主色被覆盖**：`--color-primary` 曾被后置 `:root` 覆盖为 `#0866d9`，皮肤层重声明整套 legacy 令牌后恢复 `#0071e3`。
- **按钮文字可读性**：修复容器样式污染按钮文字（面板头、数据源工具栏、店铺账号区）与 Element Plus 禁用态主按钮浅蓝底白字；行动中心「生成洞察」按钮恢复蓝底白字。
- **长文本与窄屏**：报告视图「下一步」列改为块级省略，窄屏工具栏改为堆叠布局，修复移动端标题逐字竖排。

## [1.2.0] - 2026-08-26

### Added

- **Amazon Intelligence Brief 邮件**：SMTP 邮件升级为 720px、table/inline CSS 的 HTML 简报，增加 30 秒执行摘要、合并后的 Critical Alerts、市场 KPI、BSR Top Movers、价格/Coupon/Deal、关键词变化和普通变化汇总。
- **Agent OS Signal Feed**：基于真实 `InsightEvent(RANK_SURGE)` 的组织级 `RANKING_JUMP` 信号、证据展示、状态更新和幂等 `ranking-jump-analysis` Workflow；研究结果保持人工审批边界。
- **macOS ARM64 打包入口**：Electron Builder 增加 `package:mac:arm64`、DMG 目标和 macOS ARM64 Codex 二进制解析；实际 DMG 仍需在 macOS runner 上构建、签名和公证。
- **macOS 安装包运行验收**：工作流在上传 DMG 前，使用隔离 userData 和数据库验证包内应用的页面、初始化登录与业务 API，并清理测试进程。

### Changed

- **邮件信息流**：重点事件统一展示核心变化、Why it matters、Recommended action 和 Dashboard/Listing CTA；原有 Action Center 跟进内容与 Excel 证据继续保留，邮件主题改为 `Amazon Intelligence Brief`。

### Fixed

- **采集数据可信度**：手动同日重抓通过 `forceRefresh` 贯穿队列、Worker 和详情采集器，跳过同日详情缓存；任务完成后清理前端请求/视图缓存，并避免强制任务与同目标普通任务并发写入。
- **发布依赖安全维护（2026-10-19）**：更新 Electron 43.8.0、邮件与受影响的生产依赖，保留 Express 4.x，重新锁定依赖版本。
- **打包内容过滤**：排除本地运行日志，阻止开发环境日志进入安装包。
- **Shadow 预检测试夹具**：使用同步 SQLite 快照准备备份证据，避免测试超时与异步备份任务相互干扰，保留完整性、路径和组织边界断言。

## [1.1.0] - 2026-07-30

### Added

- **多模型连接**：Agent 中心可保存多个 OpenAI、OpenAI-compatible 与 ChatGPT OAuth 连接，并在运行时自由切换主模型、备用模型和 API 协议。
- **ChatGPT OAuth**：桌面 Agent 内置官方 Codex app-server，使用独立登录目录管理 OAuth Token 与刷新；15 个 Amazon 只读工具通过动态工具桥接。

### Changed

- **安全边界**：API Key 统一由 Windows DPAPI 加密，OAuth Token 不进入 Renderer、SQLite 或应用日志；Codex 线程固定为只读沙箱并关闭非业务工具能力。
- **模型运行时**：OpenAI-compatible 连接支持自定义 HTTPS Base URL、Responses / Chat Completions 与供应商模型 ID，当前连接的模型配置同步到 API 运行状态。

### Fixed

- **桌面连接表单**：修复 Vue 响应式对象无法通过 Electron IPC 保存的问题，并补齐字段标签和清晰的连接状态展示。

## [1.0.0] - 2026-07-30

### Added

- **Amazon 单 Agent 闭环**：自然语言任务、强制新鲜度检查、15 个只读工具、证据化结构输出、行动提案、人工审批、幂等执行和组织级审计。
- **真实质量验收**：30 题金标集、顺序运行 CLI、真实组织范围发现、五项 PRD 指标和人工提醒/恢复标注。
- **Electron 桌面端**：API、Agent、Crawler 三个 utilityProcess，Windows safeStorage 密钥管理、旧 SQLite 在线迁移、进程有限重启和 NSIS 安装包。

### Changed

- **运行恢复**：Agent 重启后重新注入内存 Key；Agent/API 中断运行明确失败且不重放写操作，等待采集的 recovery 保持可恢复。
- **严格模型契约**：输出范围与证据字段改为 OpenAI strict structured output 兼容结构，五类行动使用固定 payload。
- **桌面数据与渲染**：修复打包页面空白，正式数据库迁移覆盖 WAL 数据并保留源文件与完整备份。

## [0.6.1] - 2026-07-28

### Added

- **产品运营工作台增强**：补齐 Product Operations、Launch Brief、Validation Tasks、SOP Recommendations、Team Performance 等运营执行面板与配套 API / store / 前端工作区。
- **AI 运行质量与数据新鲜度视图**：新增 `AgentQualityPanel`、`AgentDataFreshness` 及对应服务，帮助运营更快判断 Agent 输出是否可用。

### Changed

- **运营界面重构**：围绕运营信息流重排顶部动作区、概览、商品与任务工作区，统一更简洁的企业化视觉表达与更明确的状态展示。
- **采集与归档细节修正**：修正日报归档测试夹具与采集日志分页实现，保持当前队列状态机和 Element Plus 用法一致。

## [0.6.0] - 2026-07-22

### Added

#### 多租户组织隔离 (Organization Scope)
- **运营数据按 org 隔离**：类目 / 关键词 / 竞品 / 通知 / 运营表补齐 `org_id` 迁移（`store/*-organization-migration*`、`operational-scope-migrations.ts`），历史数据回填到默认组织。
- **路由级隔离测试**：`routes/*-organization-scope.test.ts` 覆盖跨组织读写拒绝路径，防止会话串数据。

#### 规则中心 (Rules Center)
- **`alert_rule_configs` + 运行时**：`store/rule-store.ts` + `schema/rule-schema.ts` + `services/rule-runtime-service.ts` —— 10 条 PRD P0 规则可启停、改阈值、冷却，并生成标准 Insight Event。
- **可运行规则集**：核心词掉页、低库存、ACOS 超标、评分下降、差评聚集、Listing 健康等（`rule-runtime-owned-evaluators.ts`）。
- **API / 页面**：`/api/rules` + `/api/rules/run` + `RulesView.vue` + `stores/rules.ts`。

#### 数据源中心 (Data Sources)
- **连接与同步台账**：`data_source_configs` / `data_source_sync_runs`（`store/data-source-store.ts`）支持 SP-API / Ads API / 公开采集 / CSV / ERP·WMS / 手工六类数据源。
- **CSV/XLSX 导入编排**：`services/data-source-*-import.ts` + `data-source-import-runner.ts` —— 自营日指标、Ads 报表、利润成本、库存假设事务化导入，行级错误 + partial 成功。
- **API / 页面**：`/api/data-sources` + `DataSourcesView.vue` + `stores/dataSources.ts`。

#### 活动排期 (Promotions)
- **`promotion_plans`**：`store/promotion-store.ts` + `types-promotions.ts` —— 多店铺/SKU 活动时间线，派生 `preparation_due` / `active` / `review_due` 等监控态。
- **准备/复盘任务联动**：`POST /api/promotions/:id/tasks` 幂等挂接 workflow task。
- **页面**：`PromotionsView.vue` + `stores/promotions.ts`。

#### 采集中心 (Collectors)
- **采集运维 API**：`routes/collectors.ts` —— `/api/collectors/run|jobs|logs|freshness|queue-stats|worker-status`。
- **快照溯源**：`snapshot-provenance-migrations.ts` + `collection-provenance.ts` —— SERP/BSR 快照补齐 `data_source` / `last_synced_at` / `sync_status`。
- **新鲜度聚合**：`store/collection-freshness-store.ts` + 前端 `CollectorsView.vue` / `stores/collectors.ts`。

#### 店铺账号 (Commerce Stores)
- **组织级店铺主数据**：`commerce_stores`（`store/commerce-store-store.ts` + `types-stores.ts`）记录站点、Seller ID、授权状态与启停。
- **API / 嵌入面板**：`/api/stores` + 数据源页 `StoreAccountsPanel`，SKU 可按店铺归属筛选。

#### 报告工作台归档 (Reports Archive)
- **日报 / 周报 / 月报归档**：`workflow_daily_reports` / `workflow_period_reports`（`store/report-store.ts` + `schema/report-schema.ts`），版本化 Markdown + 覆盖度状态。
- **工作流报告生成**：`reports/daily-workflow-report.ts` / `period-workflow-report.ts` + readiness 缺口归因（`daily-report-readiness.ts`）。
- **PDF 交付**：`reports/report-pdf.ts`（Playwright 打印）+ 前端归档面板（`DailyReportArchivePanel` / `PeriodReportArchivePanel`）。

#### AI Agent 矩阵补齐
- **Product Research**：`POST /api/ai/research-product`（`product-research-agent-service.ts`）—— 类目榜单 + 品牌矩阵切入窗口，候选 ASIN 人工确认入池。
- **Competitor Analyst**：`POST /api/ai/analyze-competitor`（`competitor-agent-service.ts`）—— 事件驱动竞品研判。
- **Report Writer**：`POST /api/ai/create-report`（`report-writer-agent-service.ts`）—— 日报/周报/月报 Markdown + 审批动作摘要。
- **统一策略**：`services/ai-agent-policy.ts` —— 置信度门槛、强制 `needs_human_approval`、禁止低置信度产出 P0。
- **Agent 中心 UI**：`AiAgentsView.vue` + `stores/aiRuns.ts`，运行历史 / 证据 / 失败原因 / 审批动作转任务 + 点赞点踩反馈。

#### 任务闭环增强
- **库存 / 利润计划转任务**：`inventory-task-service.ts` / `profit-action-task-service.ts`，证据绑定 + 幂等 sourceId。
- **执行清单导出**：`task-execution-export.ts` —— 已确认任务 CSV。
- **前端任务工作台**：`composables/useTaskWorkspace.ts` + `components/tasks/*`。

#### 洞察与共享计算
- **快照 Diff 事件**：`insights/listing-diff.ts` / `keyword-snapshot-diff-generator.ts` / `snapshot-diff-events.ts`。
- **Shared 计算模块**：`keyword-rank-matrix`、`category-diff`、`asin-dual-score`、`category-daily-kpis`、`competitor-daily-kpis`、`profit-actions` 及对应 types。

#### 前端经营工作台
- **今日经营概览**：多币种 SKU KPI 聚合、P0/P1 行动条、活动流（`OverviewOperationsPanel` / `OverviewActivityFeed` / `stores/overviewActivity.ts`）。
- **写权限门禁**：`composables/useWriteAccess.ts` + `ReadOnlyNotice.vue`，按角色 capability 控制写操作。
- **竞品趋势 / 类目 Diff / Product Research 面板**：`CompetitorTrendPanel`、`CategoryDiffPanel`、`ProductResearchAgentPanel`。

### Changed

- **README 经营中心表**扩展到规则 / 任务 / 活动 / 数据源 / 采集 / 日报周月报归档等支柱，Agent 矩阵文档化为 7 个确定性 Agent。
- **Tauri 桌面壳版本**从滞后的 `0.4.0` 对齐到 monorepo `0.6.0`（`src-tauri/tauri.conf.json` + `Cargo.toml`）。
- **Windows 开发脚本**：新增 `scripts/start-dev.ps1` / `stop-dev.ps1`。

### Fixed

- **跨组织数据边界**：遗留 monitor / snapshot / notification / daily_report 无 `org_id` 导致的串租户风险，由迁移 + 路由测试兜底。
- **Agent 低置信度 P0**：统一策略层降级为 P1，避免无证据自动抬优先级。

### Tests

- 新增约 60 个测试文件，覆盖组织隔离迁移与路由、规则运行时、数据源导入、活动排期、采集中心、报告 PDF/归档、Agent policy、任务导出与大量前端 util/store 用例。
- 既有 40+ 测试文件同步适配 org scope 与新契约。

### Documentation

- README 顶部版本徽章更新至 **v0.6.0**（2026-07-22）。
- 设计参考：`docs/design/` / `docs/design-references/` 补充运营工作台 UI 草案。

---

## [0.5.0] - 2026-07-08

### Added

#### 自营 SKU 经营中心 (Owned-SKU Operations)
- **SKU 主数据**：`store/product-store.ts` + `store/schema/product-schema.ts` + `routes/products.ts` —— 支持新增自营 SKU，记录 ASIN、站点、品牌、标题、类目、负责人与数据新鲜度。
- **日指标录入**：`POST /api/products/:id/daily-metrics` —— 销售额、订单数、库存天数、广告花费、ACOS、毛利率、BSR、核心词排名、评分、Review 数。
- **风险评分 / 机会评分**：库存风险、销售下滑、广告异常、核心词排名、评分/Review、关联事件压力加权计算；机会评分反向加权。缺失数据不编造结论。
- **页面入口**：侧边栏 `自营 SKU` 视图（`apps/web/src/components/ProductsView.vue` + `api-products.ts`），展示 SKU 列表、当日 KPI、风险/机会分、数据新鲜度与近期指标明细。

#### AI Daily Operator Agent（确定性 + 证据绑定）
- **`/api/ai/daily-brief`**：从 insight events、open workflow tasks、owned-SKU risk scores 生成 PRD 要求的"今日 5 件事"brief。
- **`ai_runs` 表** + `store/ai-run-store.ts`：持久化每次 Agent 调用的输入上下文、输出 JSON、model id、status 与 error。
- **绝不执行自动写操作**：所有推荐动作均带 `needs_human_approval: true`；低置信度 brief 不会产出 P0 动作。当前实现为确定性版本，不调用外部 LLM，不编造缺失字段。

#### Listing Health
- **Listing 快照**：`POST /api/products/:id/listing-snapshots`，抓取自有 SKU 的 listing 文本/图片/QA/Review 反射证据。
- **`/api/listing-health` 6 项检查**：标题关键词覆盖、标题长度/重复、图片覆盖、bullet 覆盖、Review VOC 反映、开放 Q&A 缺口。
- **Listing Optimizer Agent**：`/api/ai/analyze-listing`，确定性输出 + 持久化到 `ai_runs`，所有推荐 approval-gated。
- **侧边栏 `Listing Health` 视图**：队列审查、快照录入、问题检查、Agent 推荐展示。

#### Ads Workflow Diagnostics
- **`ad_daily_metrics` 表**：campaign / ad group / target / search term 维度的 spend、sales、ACOS、ROAS、CPC、CTR、CVR、budget usage 证据。
- **`/api/ads/metrics` + `/api/ads/summary`**：手动 Ads 指标录入 + 确定性 spend-waste / scale-opportunity 诊断。
- **Ads Analyst Agent**：`/api/ai/analyze-ads`，所有推荐 approval-gated。
- **侧边栏 `Ads Workflow` 视图**：campaign target 复盘、指标录入、风险/扩容检查、Agent 推荐。

#### Review VOC
- **`own_product_reviews` 表**：review text、rating、sentiment、topic tags、freshness 证据。
- **`/api/review-voc` + `/api/products/:id/reviews` + `/api/products/:id/review-voc`**：review 录入 + 30 天 VOC 汇总。
- **Review VOC Agent**：`/api/ai/analyze-review-voc`，approval-gated 推荐。
- **侧边栏 `Review VOC` 视图**：SKU triage、topic clusters、最近评论样本、Agent 推荐。

#### Inventory Replenishment
- **`product_inventory_settings` 表**：lead time、safety stock、target stock、MOQ、pack size、supplier、reorder point。
- **`/api/inventory/plans` + `/api/products/:id/inventory-plan` + `/api/products/:id/inventory-setting`**：stockout / reorder / overstock / data-gap 确定性信号。
- **侧边栏 `Inventory` 视图**：补货 triage、阈值编辑、approval-ready 订单数量推荐。

#### Profit Safety Line
- **`product_profit_settings` 表**：purchase cost、freight、FBA fee、referral rate、storage、return loss、target margin、minimum margin、Deal fee 假设。
- **`/api/profit/plans` + `/api/products/:id/profit-plan` + `/api/products/:id/profit-setting`**：current / 10% Coupon / 15% Coupon / Deal 四种价格情景 + minimum-safe 与 target-margin 安全线。
- **侧边栏 `Profit` 视图**：margin-risk triage + 成本假设编辑；**不**做自动 repricing。

#### Identity / Auth
- **`identity-store.ts` + `identity-schema.ts` + `identity-mappers.ts` + `password.ts`**：组织/用户/session/密码哈希（`PASSWORD_ALGO`）的完整 store 层。
- **`/api/auth` 路由 + `auth-service.ts`**：登录/注册/session 管理。
- **10+ 新增 store**：`ads-store.ts`、`inventory-store.ts`、`listing-health-store.ts`、`profit-store.ts`、`review-voc-store.ts`、`sop-store.ts`、`task-store.ts` + 配套 `*-schema.ts`、`workflow-mappers.ts`。
- **10+ 新增 route**：`ads.ts`、`ai.ts`、`auth.ts`、`inventory.ts`、`listing-health.ts`、`products.ts`、`profit.ts`、`review-voc.ts`、`sops.ts`、`tasks.ts`，每个均配套 `.test.ts`。

#### Worker Hardening
- **`runJobWithTimeout` 重构**：`Promise.race` + `AbortController`，超时真正终止采集（之前 setTimeout 调 abort 但不 reject 会被吞）；新增 `runJobWithTimeout` 接受 injectable runner 参数便于测试。
- **`worker.test.ts`**：20ms 超时场景下，runner 必收到 abort 信号且 `runJobWithTimeout` 抛 `AbortError`。
- **环境变量解析统一为 `intEnv()`**：maxRetries / pollInterval / concurrency / jobTimeout / heartbeat，全部带 min/max 边界保护。

#### Shared Package
- **`packages/shared/src/types-products.ts`**：新增 `SerpProductInput` / `SerpSnapshot` / `ProductRanking` 等结构体，前后端共享。
- **`amazon-url.ts` 扩展**：`isAmazonHost` / `assertAmazonUrl` 收纳所有 Amazon 域名变体（`.co.uk` / `.co.jp` / `.de` / `.com.au` 等）。

### Changed

- **类目采集 (`category-pipeline.ts`)**：TopN 完整度从硬阈值改为 ≥95% / ≥80% / <80% 三档（ok/partial/fail），partial 仍保存并记 `BsrSnapshotQuality`。
- **默认 Tab 改为 Overview**：新用户首次打开不再空白。
- **Amazon URL 校验统一**：移除硬编码 `/\.amazon\.\w{2,}$/i` 正则。
- **Vite 编译 `empty <style scoped>` 不计入 descriptor**：新组件必须带至少一条 no-op 规则占位。
- **`start.bat`** 启动脚本刷新，纳入新脚本与端口约定。

### Fixed

- **categoryUrl SSRF 风险**：`validation.ts` 使用 `amazonUrlSchema` 限制仅允许已知 Amazon 域名。
- **Side bar 版本号日期**：`version.ts` 发布日更新至 2026-07-08。
- **LF/CRLF 行尾统一**：全仓改用 LF（`.gitattributes` 强化），避免 Windows 协作时 git 持续警告。
- **Worker 进程挂掉 23h 没起来没人告警**：新增 `worker.ts` 的 `recoverStuckJobs` 启动时回收，提示用户添加 systemd/pm2 自动重启（运维侧）。

### Removed

- **`audit.zip` + `packages.zip`**：v0.4.0 不慎提交的二进制产物（约 11MB），本版本清理。
- **`action-center/prototype/`**：prototype 代码已在 v0.4.0 物理删除；本版本仅补一条 CHANGELOG 备注。

### Tests

- 单元测试数量从 v0.4.0 的 80 个文件 / 715 用例 → v0.5.0 新增约 35 个文件（routes + store + services + worker test），覆盖 10 个新路由、9 个新 store、9 个新 service 的关键路径。
- 新增 `worker.test.ts`：`runJobWithTimeout` 在 20ms 超时下必抛 `AbortError`，且传递给 runner 的 signal 已被 abort。

### Documentation

- **README 重写**：从单一"闭环总览"扩展为 5 个独立功能板块（AI Daily Operator / Listing Health / Ads Workflow / Review VOC / Inventory Replenishment / Profit Safety Line），每节交代 PRD 对应、API 路径、Agent 行为约束、是否自动写操作。
- **目录结构图** 补全所有新 store / route / service 路径。

---

## [0.4.0] - 2026-06-30

### Added

- **Amazon 域名白名单校验**：`packages/shared/src/amazon-url.ts` 新增 `isAllowedAmazonHost` / `assertAmazonUrl`，SSRF 防护（P0）
- **类目采集数据质量分级**：`category-pipeline.ts` TopN 检查改为 ≥95%=ok / ≥80%=partial / <80%=fail，避免 99/100 也整批丢弃（P1）

### Changed

- **Worker 超时可取消**：`AbortController` 替代 `Promise.race`，超时时真正终止采集，写入操作不残留（P0）
- **类目采集写库事务化**：全部写入操作包裹在 `store.runInTransaction()` 中，与关键词采集对齐，防止半截数据（P0）
- **默认 Tab 改为 Overview**：`useAppController.ts` → `activeTab` 默认值从 `"categories"` 改为 `"overview"`，新用户首次打开不再空白（P1）
- **Amazon URL 校验统一**：`competitors.ts` 的 redirect 校验改用 shared `isAllowedAmazonHost`，移除硬编码 `/\.amazon\.\w{2,}$/i` 正则（支持 `.co.uk` / `.co.jp` / `.de`）（P1）

### Fixed

- **categoryUrl SSRF 风险**：`validation.ts` 使用 `amazonUrlSchema` 限制仅允许已知 Amazon 域名（P0）
- **Sidebar 版本号日期更新**：`version.ts` 发布日更新至 2026-06-30

### Removed

- `apps/web/src/components/action-center/prototype/` 整目录（prototype 代码，已物理删除）

### Tests

- 单元测试总数：**80 测试文件 / 715 用例全绿**
- 适配数据质量分级：`category-intelligence.test.ts` 中 duplicate ranks 用例从 "rejects" 改为 "accepts at partial quality"

---

## [0.3.0] - 2026-06-27

### Added

- **Action Center 重写（Variant B 胜出）**：`ActionCenterPanel.vue` 替换为 production 版（634 行），三栏 status 信息架构（TODO / Watching+ReviewPending / Followed+Reviewed+Ignored），单抽屉 + filter 草稿 + retry/refresh 按钮。完整决策记录在 `docs/adr/0006-action-center-variant-choice.md`
- **`action-center/` 12 个新组件**：`InsightEventDrawer` / `InsightScoreBadge` / `AsinGroupCard` / `AsinGroupList` / `BrandPlaybookCard` / `PriceTimelineCard` / `WatchStateSelector` / `StrategyTags` / `AttributionTags` / `ActionCenterKpiCards` / `ReviewQueuePanel` / `InsightEventList`（替换原有散落的 event UI）
- **Brand Playbook 系统**：`apps/api/src/insights/brand-playbook.ts`（357 行）+ `routes/brand-playbooks.ts` + shared 类型（`BrandPlaybookProfile` / `BrandPlaybookPriceBand` / `BrandPlaybookStrongAsin` / `BrandPlaybookActivityFrequency` / `BrandPlaybookCouponIntensity` / `BrandPlaybookNewProductFrequency` / `BrandPlaybookAsinCountChanges` / `BrandPlaybookSurgeCycle`），把"竞品品牌"数据聚合成可读画像（强势 ASIN、价格带、活动频率、优惠券强度、新品节奏、ASIN 数量变化、爆发周期）
- **Worker Store + 任务健康度**：`apps/api/src/store/worker-store.ts` + `store/schema/worker-schema.ts`，采集任务状态机扩展（claim / stuck / recover），配套 `recover-stuck-jobs.mjs` / `insert-stuck-job.mjs` / `push-test-job.mjs` 调试脚本（已迁移到 `tools/`）
- **周期洞察报告（Period Insight Report）**：`apps/api/src/reports/period-insight-report.ts` + `period-insight-ai-summary.ts` + `routes/reports.ts` 新增 `/api/reports/period-insight`，前端 `ReportsView` 集成 `periodInsightReport` prop + AI 摘要触发按钮
- **Insight Report（每日洞察报告）**：`apps/api/src/reports/insight-report.ts` + `routes/insights.ts` 重新整理，分离"今日洞察"和"周期洞察"两条路径
- **`categories/` 子目录重排版**：4 个新组件 `CategoryHeader` / `CategoryKpiCards` / `CategoryLanePanel` / `CategoryInsightStrip` 替代散落的 panel，类目情报页信息密度更紧凑
- **新 drawer**：`CategoryDailyBriefingDrawer`（替代旧 `CategoryDailyBriefingPanel`）+ 改进的 `InsightEventDrawer`
- **新 panel**：`OverviewTopActionsPanel`（概览页顶部行动建议）/ `FreshnessBadge`（数据新鲜度标记）/ `CompetitorPoolKpiCards` / `CompetitorPoolInsightPanel`
- **`useInsightEventsStore`**：新增 `brandPlaybook` / `selectedPriceHistory` / `filters` 草稿协同 / `loadPeriodInsightReport` / `openActionCenterForEvent` action
- **`useCategoryDailyBriefing`**：lane 事件分桶 + 抽屉状态机复用
- **`packages/shared` 新类型**：`BrandPlaybook*` 8 个 + `PeriodInsightReport` / `InsightReport` / `AsinGroup` / `StrategyTag` / `AttributionTag` + `strategy-tags.ts` 模块（独立可测试的标签分类）
- **`docs/adr/`**：架构决策记录目录 + ADR-0006 (Action Center Variant B 选型)
- **`docs/archive/prototype-snapshot/`**：Action Center prototype 三个 variants + 共享组件完整快照（决策已沉淀到 ADR，原目录清理留待用户跳出 sandbox）

### Changed

- **Action Center 信息架构**：从单列表+行内详情（pre-0.3.0）→ 三栏 status 漏斗（Variant B）。漏斗心智模型忠实于 Insight 流程本质
- **AppSidebar 底部版本号**：显示从 `0.2.0` 升到 `0.3.0` + 发布日期
- **`useAppController`** 暴露 `openActionCenterForEvent` / `loadPeriodInsightReport` 给顶部行动建议和报告页 AI 摘要触发
- **类目详情页 4 个筛选 + 分页**从 0.2.0 的设计稿落实到代码（`useCategoryStore` 增加 `bsrTablePage` / `bsrTablePageSize` / `iceTypeFilter` / `dealCouponFilter` + `pagedCategorySnapshots` getter）
- **Prime Day Deal 正则扩展**：在 0.2.0 的 `Prime Big Deal Days` 修复基础上，新增 `Prime Early Access Deal` / `Prime Member Exclusive Deal` / `Prime Exclusive Savings` / `Prime Day Exclusive` 变体（`dealPatterns` + `validPromoText` allowlist 同步），覆盖 Amazon 真实活动文案

### Fixed

- **Coupon / Deal 脏数据残留**（0.2.0 修复的延续）：`preserveKnownCommercialFields` 严格不 fallback 到昨日值，snapshot 状态如实反映
- **`useCategoryDailyBriefing.ts:179` 注释悬空引用**：原本"与 prototype VariantC 一致"在 prototype 目录删除后失效，改为不依赖 prototype 命名的描述

### Tests

- **单元测试总数**：71 测试文件 / **684 用例**（19s，比 0.2.0 的 310 翻一倍）
  - 新增（api）：`brand-playbook` / `worker-store` / `routes/brand-playbooks` / `routes/insight-events` / `routes/insights` / `routes/reports` / `category-pipeline-helpers` / `notifications/content` / `parsers/parser-utils`（+11 deal + 6 coupon）
  - 新增（shared）：`strategy-tags` / `insight-events`
  - 新增（web）：`insightEvents`

### Removed

- `apps/web/src/components/action-center/prototype/`（10 文件 ~75KB）：3 variants + PrototypeSwitcher + NOTES + shared 子目录。**git 索引已清除**（`git rm --cached`），**物理快照归档**到 `docs/archive/prototype-snapshot/`，原目录因 Windows sandbox (Codex) 下 Remove-Item / mavis-trash / send2trash 全部 EPERM 留待用户跳出 sandbox 后手动 `Remove-Item -Recurse -Force` 清理

### Notes

- ADR-0006 记录 Variant B 选型决策 + 次选中从 Variant C 偷的抽屉动画细节，从 Variant A 偷的 KPI 排布降级逻辑
- prototype 物理清理是 v0.3.0 收尾唯一手动步骤（用户跳出 sandbox 后一行 `Remove-Item`）
- 4 处 `package.json` 版本同步 0.2.0 → 0.3.0；`apps/web` / `apps/api` 里 `@amazon-monitor/shared` 依赖版本同步

---

## [0.2.0] - 2026-06-24

### Added
- **竞品池页 UI 重写**：`CompetitorsView` 顶部加 5 个 KPI 卡片（总竞品数 / 核心 / 新进 / 价格波动 / 高优先跟进），右侧加"竞品洞察建议"面板（重点关注 ASIN + 价格活跃 / 促销中 / 核心分层三项统计）
- **类目情报页 UI 重写**：拆分为 `CategoryHeader` + `CategoryKpiCards` + 三个 `CategoryLanePanel`（Movers / Promotions / Fading）+ `CategoryInsightStrip` + `CategoryBoardPanel` + `CategoryDailyBriefingDrawer`，对照截图重排版
- **详情抽屉 class 命名统一**：`.briefing-drawer*` / `.briefing-tag` / `.briefing-image-fallback` → `.drawer-*`
- **类目情报页 lane 卡片可点击打开详情**：复用 `useCategoryDailyBriefing` 的 `drawer` 状态，事件详情走 event mode 抽屉
- **其他信号洞察条**：`Review 增长 Top 品牌` / `价格下降最多` / `近期风险提示` 三个箭头变 button，点击跳到 BSR 表格并预置筛选
- **侧边栏底部显示版本号**：v0.2.0 + 发布日期，点击跳转本文件
- **CHANGELOG.md**：本文件，Keep a Changelog 格式
- **apps/web/src/constants/version.ts**：版本号单一来源，从根 package.json 静态导入
- `useCategoryDailyBriefing` 追加 8 个字段：`moversEvents` / `promotionsEvents` / `fadingEvents` / `couponEndCount` / `dealEndCount` / `activityEndRankDropCount` / `reviewGrowthTopBrands` / `yesterdayKpiDelta` / `priceDropTopItems` / `allInsightCards`
- `useCompetitor` / `useCompetitors` 暴露 `competitorKpis` / `competitorInsightSuggestion` getter
- `useCategoryStore` 追加 `bsrTablePage` / `bsrTablePageSize` / `iceTypeFilter` / `dealCouponFilter` + `pagedCategorySnapshots` getter

### Changed
- **类目情报页 BSR 表格加 4 个筛选**：ICE TYPE / Deal-Coupon / 排名窗口 / 搜索框；新增 20 条/页分页器，筛选变更自动 reset page=1
- **`preserveKnownCommercialFields` 删除 coupon/deal 脏数据 fallback**：`couponText` / `dealBadge` 严格反映今天 parser 真实输出（null 就是 null），不再回退到昨日值
- `categories/prototype/` 8 个文件删除（Variant A/B/C 已被新版 CategoriesView 吸收）
- 11 个旧 Category* panel 删除（ActivityPanel / BrandMatrixPanel / DailyBriefingPanel / IntelligencePanel / InsightsPanel / MovementPanel / PriceHistoryPanel / QualityPanel / SignalsPanel / SummaryMetrics / ReviewGrowthPanel）
- 3 个旧 CategoryMonitor* 文件删除（创建 / 启停类目表单迁到 CategoryHeader 的 ⚙️ 管理模态）
- 3 个情报子组件删除（OverviewStage / FocusQueue / SignalIntensity）
- `composables/useCategoryOverviewStage.ts` 删除
- **样式清理**：`dashboard.css` 删除 `.briefing-*` / `.insight-card*` / `.intel-stage-*` / `.review-growth-*` / `.monitor-summary` / `.opportunity-*` / `.price-radar-*` / `.signal-feed-*` / `.daily-briefing` 等孤儿规则共 ~830 行
- `parser-utils.ts` `dealPatterns` 正则扩展：增加 `prime\s+big\s+deal\s+days?` / `prime\s+early\s+access\s+deal` / `prime\s+member\s+exclusive\s+deal` / `prime\s+exclusive\s+savings` / `prime\s+day\s+exclusive` 变体，4 处文件（`parser-utils.ts` + 3 个 inlined parser）同步
- `validPromoText` allowlist 同步扩展同样的变体
- 4 处 `package.json` 版本 0.1.0 → 0.2.0；`apps/web` / `apps/api` 中 `@amazon-monitor/shared` 依赖版本同步
- App.vue 删除 `CategoriesPrototype` DEV-only 分支（生产 / DEV 统一走 `CategoriesView`）
- `useAppController` 暴露 `createCategory` / `toggleCategory`，给 CategoryHeader 管理模态用
- `useCategoryDailyBriefing` 的 `icons` 参数改为可选（defaults undefined）
- `CategoryBoardPanel.vue` 加分页 + 新筛选；store 的 `pagedCategorySnapshots` getter 自动 clamp 越界 page

### Fixed
- **Prime Day Deal 字段未抓到**：`dealPatterns` 正则此前只匹配 `prime day deal` 单日变体，无法识别 Amazon 实际活动文案 "Prime Big Deal Days"（多日）、"Prime Early Access Deal"、"Prime Member Exclusive Deal" 等。修复后 snapshot.dealBadge 不再为 null，deal_start / deal_end 事件能正确触发
- **coupon / deal 脏数据残留**：`preserveKnownCommercialFields` 在今天 parser 返回 null 时回退到昨日 coupon/deal 值，导致商品实际无 coupon 但数据库 couponText / couponValue / couponRate 仍是历史值；coupon_end / deal_end 事件因此永远不触发。修复后 coupon 状态如实反映，下一轮采集即可自愈
- `CompetitorDrawerPanel` 类型断言缺失导致 `vue-tsc` 报错（`title` 属性不接受 `string | null`）
- `.briefing-kpi` / `.briefing-main-grid` 等媒体查询块中残留的孤儿 class 引用清理
- `dealPatterns` 正则 `\b[$€£¥]` 在字符串开头的 `$` 处不形成 word boundary（这是 JS word boundary 语义限制，本 PR 不修，仅在测试中以 % 形式覆盖）

### Tests
- `parser-utils.test.ts`：新增 11 个 `dealPatterns` + 6 个 `couponPatterns` 用例（含 Prime Big Deal Days 等变体）
- `category-pipeline-helpers.test.ts`（新建）：16 个 `validPromoText` 用例 + 9 个 `preserveKnownCommercialFields` 回归用例（**关键**：今天 parser 返回 null 时 couponText / dealBadge 必须为 null）+ price/rating/review fallback 容错 + 跨 ASIN 行为 + 首次采集
- 单元测试总数：287（api）+ 19（shared）+ 4（web）= **310 测试全绿**

### Removed
- `apps/web/src/components/CategoryActivityPanel.vue`
- `apps/web/src/components/CategoryBrandMatrixPanel.vue`
- `apps/web/src/components/CategoryDailyBriefingPanel.vue`（被新版 CategoriesView 吸收）
- `apps/web/src/components/CategoryIntelligencePanel.vue`
- `apps/web/src/components/CategoryInsightsPanel.vue`
- `apps/web/src/components/CategoryMonitorOverview.vue`
- `apps/web/src/components/CategoryMonitorPanel.vue`
- `apps/web/src/components/CategoryMonitorTable.vue`
- `apps/web/src/components/CategoryMovementPanel.vue`
- `apps/web/src/components/CategoryOverviewStage.vue`
- `apps/web/src/components/CategoryFocusQueuePanel.vue`
- `apps/web/src/components/CategorySignalIntensityPanel.vue`
- `apps/web/src/components/CategoryPriceHistoryPanel.vue`
- `apps/web/src/components/CategoryQualityPanel.vue`
- `apps/web/src/components/CategorySignalsPanel.vue`
- `apps/web/src/components/CategorySummaryMetrics.vue`
- `apps/web/src/components/ReviewGrowthPanel.vue`
- `apps/web/src/composables/useCategoryOverviewStage.ts`
- `apps/web/src/components/categories/prototype/`（8 个文件）
- `data/amazon-monitor.sqlite.bak-20260609-*`（22 MB 过时备份）
- `output/playwright/*.png` / `tmp-ui-check/*` / `.playwright-mcp/*`（Playwright 临时产物）

### Notes
- "较昨日 N"差值本次先以 `null` 占位显示 `-`，等后端补 `yesterdayKpiSnapshot` 字段（`/api/categories/:id/detail` 响应包追加，或新增 `/api/kpi-diff?date=` 端点）；store / composable 已有预留位，无需前端再改
- "Coupon 结束" 等事件需要至少一次完整 `npm run collect:category` 触发，让上一次 parser 输出的真实状态覆盖历史脏数据
- 项目从本版本起按 SemVer 管理：bug fix → PATCH，新功能 / UI 改进 → MINOR，破坏性 API 变更 / 升级依赖 → MAJOR

---

## [0.1.0] - 2026-05-01

### Added
- 初始发布：Node 22.12+ / Vue 3 / Express 4 / Playwright / SQLite monorepo
- 类目 / 关键词 / 竞品 / 概览 / 预警 / 通知 / 报告 / 日志 8 个 Tab
- BSR 快照采集、关键词排名监控、竞品入池、活动事件跟踪
- Playwright 截图保存到 `data/collector-screenshots/`（采集失败容错）
- 缓存键包含版本号和日期，解析器升级后自动失效
- SQLite 嵌套事务用 SAVEPOINT（见 `apps/api/src/store/sql-utils.ts`）
- 路由注册顺序：固定路径（如 `/collect/run`）在参数路径（如 `/:id`）之前
- 35 个测试文件、333 个测试用例，参数化 SQL，全程零 `any`
- 全部 View 组件 `defineAsyncComponent` 懒加载，ECharts 走 manual chunks
- AUDIT_REPORT.md 记录 46 项审计
