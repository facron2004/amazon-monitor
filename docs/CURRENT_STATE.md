# Amazon Monitor 当前状态

## 2026-11-09 PR3 更新

已完成 Review VOC 与业务事实 Agent 编排、跨源因果假设门禁与检索 Embedding 成本汇聚：新增受限只读工具 `analyze_review_insights` 及 `ev1:review_voc_insight` 证据记录；确定性校验器支持 VOC 样本分子/分母核验，并对混淆评论/VOC 与业务指标为确定性事实的结论触发 `causal_claim_as_fact` 门禁（要求标为 `hypothesis` 且置信度 `<= 0.49`）；升级 `review-voc-remediation` 工作流为 `voc-and-retrieval`；将 `review_embedding_calls` 用量与费用汇入 `AgentRunMetering` 和 `AgentRuntimeQuality`；工作台 VOC 面板支持一键派发 Agent 调查。242 个测试文件 / 1,326 项测试、五工作区构建、OpenAPI 路由契约与离线评测全部通过；真实外部模型与获授权语料 E2E 仍为 BLOCKED，详见 [PR3 交付记录](PR3_VOC_AGENT_ORCHESTRATION.md)。

## 2026-11-05 PR2 更新

已补自动原文/查询 Embedding、版本化分片、增量索引、租约缓存、批量并发/失败重试及独立调用计量；沿用现有 FTS/cosine/RRF 和手工向量。默认关闭，缺服务或完整索引时明确回退 keyword。工作台可查询/重试索引并核对命中片段。1,319 项测试、五工作区构建、72 问本地 HTTP 合成链路及桌面/手机验收通过；真实模型和获授权语料质量验收仍为 BLOCKED。未进入 PR3，详见 [PR2 交付记录](PR2_REVIEW_EMBEDDINGS.md)。

## 2026-11-05 PR1 更新

已加入版本化问题标注、规则 VOC、人工纠正、原文归档及两个业务日期窗口的样本统计。Review/QA 分列，hash 或来源替换后旧标签失效，缺少总体覆盖时趋势仍为 unknown。工作台支持分析、引用回跳和人工修订。1,284 项测试、五工作区构建及合成浏览器验收通过；真实数据/模型 E2E 仍为 BLOCKED。详见 [PR1 交付记录](PR1_REVIEW_INSIGHTS.md)。

## 2026-11-05 PR0 更新

最新只读基线与本轮交付见 [REAL_DATA_BASELINE.md](REAL_DATA_BASELINE.md)：当前 HEAD 为 `6fbc1db`，工作树最初干净；11 月 5 日已有 3 次关键词和 2 次类目成功采集记录。竞品 Review/QA 与 Agent run 仍为空，真实评论研究为 BLOCKED。新增只读覆盖 API / CLI 及工作台视图，区分索引更新时间与业务时间覆盖；本轮不实施 VOC / Embedding。下文保留为历史阶段记录。

审查日期：2026-11-04。源码基线为 `amazon-monitor@5bc1f0acf969176195eff8c99e4feec974596603`，工作区另有未提交修改。本轮依据当前源码和隔离测试；下文默认 SQLite 数据观察来自上一阶段，本次未重查业务数据库。

## 运行与采集链路

- 仓库是 npm workspaces Monorepo，包含 `packages/shared`、`apps/api`、`apps/web`、`apps/agent` 和 `apps/desktop`。根目录脚本分别启动 API、Web 与 Worker。
- `apps/api/src/index.ts` 打开 SQLite Store、注册 Express 应用并启动定时器。默认每日 09:00（Asia/Shanghai）将启用的关键词和类目任务写入队列；`RUN_WORKER=true` 时也可在 API 进程内启动 Worker。
- `apps/api/src/worker.ts` 的 `startWorker` 领取带租约的队列任务，`runCollectJob` 分派到 `runCollectionForKeyword` 或 `runCategoryCollectionForMonitor`。
- 关键词链路为 Playwright 搜索采集 → `analyzeDailyChanges` → 事务内替换快照并写入变化、告警、竞品和日报。类目链路为 Playwright Best Sellers 采集 → BSR 质量分级 / `analyzeCategorySignals` → 事务内替换快照、价格历史、品牌矩阵、活动事件、信号和类目日报。
- API 定时任务还负责通知发送和 SP-API 同步排队；Worker 处理关键词、类目及 SP-API 同步任务。页面采集失败写入任务日志；类目低覆盖数据会标为 partial 或失败。

## 数据与实体

- 公开页面采集使用 `PlaywrightAmazonSearchCollector` 和 `PlaywrightAmazonBestSellerCollector`。数据源中心还包含 CSV/XLSX 导入入口；SP-API 是单独配置的只读连接，实际授权状态未在本次审查中确认。
- `amazon_keyword_serp_snapshot` 保存 ASIN、站点、快照日期、关键词排名、价格、币种、评分、评论数、BSR 及来源时间。关键词快照没有数据库级复合唯一约束；采集流程按关键词和日期事务化删除后重写，并在同一关键词采集结果中按 ASIN 去重。
- `amazon_bestseller_rank_snapshot` 保存类目、站点、日期、ASIN、BSR、价格、币种、评分和评论数。类目采集同样按类目和日期事务化替换。
- `amazon_bsr_rank_history` 有 `(snapshot_date, source_type, source_id, asin, category)` 唯一约束；`amazon_product_price_history` 有 `(snapshot_date, category_id, asin, marketplace)` 唯一约束。业务日期使用日期字段，采集时刻另存为 ISO 时间。
- `own_product_reviews` 是自营商品 Review VOC 表，按商品、日期、来源 ID、标题和正文去重；仓库没有竞品 Review 全文的授权导入或 Hybrid RAG 存储。

## 监控、Agent 与界面

- 关键词告警由 `analyzeDailyChanges` 生成；类目变化通过信号和 Insight Event 生成器进入行动中心。告警阈值、通知、任务和历史趋势由现有 Store / API 承接。
- `apps/api/src/routes/ai.ts` 提供 7 类业务 Agent API，并将结果写入 `ai_runs`。`apps/api/src/routes/agent.ts` 提供交互式 Agent session、run、SSE 事件、取消、审计及审批动作接口。
- `AgentRuntimeService` 连接桌面 Agent 传输或 `executeAmazonAgentRun`；后者使用 `StoreAgentToolBackend` 调用 15 个只读工具。工具输入由 Zod 校验，查询按组织隔离且结果有界；Agent run、事件、步骤、工具结果和审批提案分别写入 `agent_*` / `action_*` 表。
- 外部 Agent SDK 默认关闭（`AGENT_SDK_ENABLED=true` 才启用）。Agent 有轮数、单工具和整次运行时限；整次时限由 API 统一约束 API/桌面路径，默认 10 分钟。Token 用量与成本字段仍待接入。
- `AgentConversationWorkspace.vue`、`AgentRunDetail.vue` 和 `AgentRunList.vue` 展示运行进度、结论、证据数量和新鲜度；现有业务 Agent 页面另外展示 AI 运行历史与反馈。
- 报告证据边界已从引用存在性升级为事实校验：工具返回规范 ID 及 `evidenceRecords`，新报告包含结构化 `facts`，API 在创建提案前核对成功工具存档中的来源、scope、数值、币种及新鲜度。部分结论有效时保留 partial，但不生成非补采提案；全部无法核验时保存 insufficient_evidence。ASIN 历史和竞品比较仍要求站点与类目范围。
- 质量面板将 `deterministic-*` 规则分析与模型配置路径分别计数；真实评测还依据 `model.started` 审计标记模型路径。模型名称和源码开关不单独证明真实调用已经成功。

## 质量基线

- 修改前运行 `npm test -- --silent`：shared 70、agent 62、api 705、web 235、desktop 35，共 **1107 个用例，全部通过**（214 个测试文件）。
- 默认本地数据库最近 7 天没有采集任务日志，告警数为 0。没有真实采集样本，因此采集成功率、异常率和 Agent 响应耗时目前不可计算；这不代表采集链路已在生产环境验证。

## 上一阶段实施后验证

- `npm test -- --silent`：shared 70、agent 73、api 706、web 235、desktop 35，共 **1119 个用例通过**（215 个测试文件）。
- `npm run typecheck` 通过（shared / API / Vue 类型检查与前端生产构建）；`npm --workspace @amazon-monitor/agent run build` 通过。
- 前端打包有来自 `@vueuse/core` 的 Rollup 注释位置警告，但构建成功。

## API 引用门禁实施后验证

- `npm test -- --silent`：shared 70、agent 73、api 714、web 235、desktop 35，共 **1127 个用例通过**（216 个测试文件）。
- `npx tsc --noEmit --project apps/api/tsconfig.json`、`npx vue-tsc --noEmit --project apps/web/tsconfig.json` 和 `git diff --check` 通过。
- 新增覆盖：成功工具结果引用规范化、伪造引用降级、失败工具结果不作为证据、冲突 ID 拒绝、无结论时拦截非补采行动，以及 API 在创建提案前执行校验。

## M1 事实与评测增量（2026-11-04）

- 保留原有未提交改动继续开发；没有 fetch/pull、切换分支、提交或修改业务数据库。
- 新报告以 v2 契约区分 fact/hypothesis 和完整性；旧 JSON 保持可读。事实正文和摘要由核验后的字段生成，避免正确结构化字段旁边仍保留错误自由文本。
- ev1 证据 ID 区分 category/keyword/price/activity/brand 表来源，包含主键、站点、业务日期与实体范围。同一记录跨工具引用保持一致。
- 30 个合成事实样本包含错误 BSR、伪造/冲突引用、跨站点/ASIN/类目、日期、币种、正文数字矛盾、过期和失败工具。详细口径及复现命令见 AGENT_GOLD_EVALUATION.md；这些结果不代表生产模型准确率。
- 真实评测保留原 30 题及原五项结构指标，另报事实/引用准确性、任务完成、错误分类、路径和 E2E 耗时；无样本保留 null。
- 验证只使用单元测试、内存/临时测试库和离线 fixture。真实模型、抓取、Review 数据权限及用户采纳效果均未验收。

### M1 最终验证

- `npm test -- --silent`：shared 70、agent 105、api 729、web 235、desktop 35，共 **1174 个用例、219 个测试文件全部通过**。
- `npm run build` 通过（shared、agent、API、Vue 生产构建和 desktop）；最后的 shared/agent 增量也已重建。API、Web、Desktop 的独立 noEmit 检查通过。
- `npm run test:openapi-routes`：4 个契约检查通过；`git diff --check` 通过。
- 离线事实评测 CLI 成功，输出 `output/agent-fact-regression-2026-11-04.json`。30/30 接受/拒绝结果与合成标注一致，真实模型调用数为 0。
- 构建仍有已有的 VueUse PURE 注释提示；没有阻断构建。没有执行浏览器端到端测试或安装包验收。

## 执行可靠性续作与验证（2026-11-04）

- Agent run 支持可选幂等键，按组织/用户/会话隔离；服务端对请求输入、任务类型及规范化 freshness 计算指纹。同键重放返回既有运行，改内容返回 409；created 原子领取后仅派发一次。SDK 开关仍前置，关闭时创建/重放入口返回 503，已有运行可继续读取。
- 前端不确定请求重试及详情刷新失败后沿用原键；成功后再次主动提交使用新键。并发点击受提交锁保护，消息和运行列表按 run ID 去重。
- 非补采行动必须逐条绑定提供了已核验事实的引用，目标及正文数值按当前提案自己的证据核对。引用持久化并显示于审批面板；人工改动内容清除绑定，旧版本保留原引用。
- 整次执行时限由 API 统一管理，覆盖本地 SDK 与桌面 OAuth 路径，默认 600000ms，可用进程变量 AGENT_RUN_TIMEOUT_MS 调整至 1000–1800000ms。完成/进入待审批或取消后清除时限；超时标记 failed、结束运行中工具并请求中断。迟到输出不会创建提案。桌面 API 环境白名单已包含此变量。
- Schema 使用兼容加列和唯一索引；内存数据库验证旧记录与重复升级，不直接修改业务数据库。
- `npm test -- --silent`：shared 70、agent 110、api 748、web 239、desktop 35，共 **1202 个用例、222 个测试文件全部通过**，比上一批增加 28 个用例。
- API、Web、Desktop 的 noEmit 类型检查、五工作区生产构建和 `git diff --check` 通过；OpenAPI 契约检查 4 项通过。仍有已有的 VueUse PURE 注释提示，构建成功。
- 没有执行真实模型/账户、采集、浏览器端到端或安装包验收。Token/费用计量、真实路由质量和获授权的竞品 Review RAG 仍待后续。

## PR3–PR6 继续开发（2026-11-04，当前状态）

- 按用户选择使用合成 Review/QA。新增独立评论表、来源和授权依据、JSON/CSV 导入、去重更新、内容版本、FTS5 触发器/重建、中英文检索及范围过滤。
- 完成提供向量的 cosine top-K、RRF 和可选重排器接口，接入 search_review_evidence、预规划及 SDK/OAuth 后端。语义候选上限及回退模式显式返回，没有自动调用真实 Embedding 服务。
- 输出新增 textFacts 精确引文校验；原文回跳从本次成功工具归档读取，后续导入不会替换旧报告的引用文本。合成来源显示标记，不生成真实执行提案。
- 复用 review-voc-remediation，缺评论时等待，导入后恢复重查并进入人工审批；当前分析是原文整理，主题占比、趋势和因果未宣称已验证。
- 对话默认自动分类；新增 50 题分类混淆矩阵及 72 题检索对照（均为合成标签/向量，不代表真实用户或模型质量）。
- SDK/OAuth 用量快照按调用去重，重试单独计量，API 保存显式模型费率快照。缺失用量/缓存分解/费率保持未知，OAuth 订阅不推算 API 费用。
- 7/30/90 天 UTC 运行 cohort 汇总根提案采纳/修改/驳回原因、限定 agent_run 来源的任务复盘及 E2E P50/P95。模型阶段含其中工具时间，不能解释为纯模型计算时间。
- 页面入口：Agent 中心 → 对话 → 评论 / QA 证据工作台；提供合成样例、导入/检索、沿用当前问题进入研究，以及已完成报告的原文查看。

验证：`npm test -- --silent` 为 shared 74、agent 117、API 764、web 242、desktop 37，共 **1234 个用例、230 个测试文件通过**。五工作区生产构建、独立类型检查、scripts 类型检查、4 项 OpenAPI 契约及 266 个路由/271 个 OpenAPI 操作的覆盖检查通过。最终前端增量另行完成生产构建；Git diff 检查通过。

Playwright 使用临时内存服务验收样例导入、检索及报告原文回跳；证据在 output/playwright。真实模型调用为 0，没有修改业务数据库。构建仍有原有 VueUse PURE 注释提示；Electron 安装包和真实业务验收未运行。

逐项差距见 [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md)，复现、接口和指标口径见 [REVIEW_RETRIEVAL_AND_METERING.md](REVIEW_RETRIEVAL_AND_METERING.md)。旧段落保留为阶段记录，当前状态以本节为准。
