# PR2 交付与验收：自动向量和增量 Hybrid 检索

2026-11-05，分支 `amazon-monitor`，HEAD `6fbc1db408fcdb41a2680375abf9c4d2a48491db`。本阶段仅实施 PR2；保留 PR0、PR1 和其余未提交修改，没有 commit、push、pull 或 reset。技术实现与合成验证完成，真实模型/真实语料验收仍为 **BLOCKED**；本报告不表示真实检索质量已经达标。

## 修改内容与复用点

沿用现有 Review 主表、FTS5/BM25、cosine、RRF、重排回调和原文归档。新增向量生命周期，用户可以直接导入无向量原文、输入普通检索问题。连接可用且范围内有完整索引时自动生成查询向量；否则返回实际 keyword 模式和原因。

| 模块 | 关键文件与行为 |
| --- | --- |
| 契约 | `packages/shared/src/types-review-embedding.ts`；增加索引状态、连接版本、调用记录、命中片段 DTO |
| Provider | `apps/api/src/services/review-embedding-provider.ts`；可替换接口、OpenAI 兼容 HTTP 适配、响应模型/维度/index 校验、脱敏错误码 |
| 批量生成 | `review-embedding-service.ts`；批大小 16、每个 Store 服务最多 2 个并发、超时/重试、精确输入缓存与租约 |
| 分片 | `review-chunking.ts`；完整短 Review、长 Review 段落优先/句子边界、完整 QA、精确原文偏移 |
| 增量索引 | `review-indexing-service.ts`；导入后台索引、当前 hash 检查、整篇原子发布、失败重试 |
| 查询 | `review-query-embedding.ts`、原 `review-retrieval-service.ts`；自动查询向量、可解释降级、每篇取最高分片后参与 RRF |
| 存储 | `store/review-embedding-store.ts`、`store/schema/review-embedding-schema.ts`；缓存/版本索引/分片/调用记录四张增量表 |
| HTTP | 原 `routes/review-documents.ts`；导入接线、生成/重试、状态与调用记录 |
| 界面 | `ReviewIndexingPanel.vue`、`stores/reviewIndexing.ts`、原 `ReviewEvidenceWorkbench.vue`；状态分页、重试、未知费用、自动查询来源和命中原文片段 |
| 运行配置 | `.env.example`、桌面 `process-environment.ts`；独立 opt-in，凭据只传 API 子进程 |
| 验证 | 三个服务测试文件、HTTP 集成测试、Pinia 状态测试、桌面环境隔离断言、`scripts/evaluate-review-embeddings.ts` |

没有接真实 reranker，也没有增加第二套 Agent、向量数据库或工作队列。缺少人工标注的真实收益证据，本阶段保留现有重排注入接口及其越界保护。

## 配置、接口与兼容性

自动服务默认关闭，未修改本地 `.env` 或复用聊天/OAuth 密钥。只有明确配置以下独立参数并将开关设为 true，才发送获准使用的原文或查询文本。配置变更后需重启 API。

```dotenv
REVIEW_EMBEDDING_ENABLED=false
# REVIEW_EMBEDDING_BASE_URL=https://api.openai.com/v1
# REVIEW_EMBEDDING_API_KEY=<independent-provider-key>
# REVIEW_EMBEDDING_MODEL=<exact-response-model-id>
# REVIEW_EMBEDDING_DIMENSION=<expected-output-dimension>
# REVIEW_EMBEDDING_USD_PER_MILLION_INPUT_TOKENS=<verified-rate>
```

请求采用 `/embeddings`、字符串数组 input 和 float 编码；按响应 index 还原顺序，严格验证模型、维度、数量、有限非零向量。未发送通用 dimensions 缩短参数，不能假定所有兼容模型都支持它。契约核对来源：[OpenAI Embeddings 官方接口](https://developers.openai.com/api/reference/resources/embeddings/methods/create)。本轮没有真实供应商请求。

| 接口 | 行为与权限 |
| --- | --- |
| `POST /api/review-documents/import` | 保留原 counts/sourceType，另加 `semanticIndexing=accepted/not_configured`；accepted 仅表示后台工作已受理。原导入权限与批大小 100 保持 |
| `POST /api/review-documents/index` | `manage_data_sources`；当前范围本页生成/重试，202 回执含 profile、sourceType、选中文档数；默认 25、最多 100 条 |
| `GET /api/review-documents/index-status` | 当前登录组织；marketplace、逗号分隔 asins、sourceType、可选日期/类型/最高星级、limit/offset。完整范围 totals 与分页明细分开计算 |
| `POST /api/review-documents/search` | viewer 可检索；未给手工查询向量时尝试自动路径。无业务数据写入，但可能写入向量缓存与调用审计 |

调用组织来自登录会话，不能由请求覆盖；接口拒绝调用者指定 provider、model 或 endpoint。状态接口仅返回安全的连接标识、模型、维度和错误码，不返回 key、endpoint、请求原文或向量。

原 `embedding={model,vector}` 导入和 `queryEmbedding` 路径继续可用，既有无向量语料无需迁移。新增 `matchedChunk` 和 `embedding.origin/profile/fallbackReason/callIds` 是可选响应字段。默认未启用时全文检索正常工作，状态覆盖为 null/未知。

新增表为 `review_embedding_cache`、`review_embedding_indexes`、`review_embedding_chunks`、`review_embedding_calls`，通过现有 schema 初始化创建；不重建或删除 Review 主表，不改旧列。复合组织外键、版本唯一约束、参数化 SQL 与 SAVEPOINT 事务复用现有机制。schema 版本仍为 2，无破坏性迁移；重复初始化、旧语料保留及 reset 顺序已有测试。

## 索引、边界与费用语义

- 文档索引按组织、原文 ID、原文 contentHash、provider/model/dimension、分片 schema 版本区分。当前版本全部分片验证成功后，才在事务中发布 indexed；半成品和旧 hash 不参与语义检索。
- 缓存按组织、synthetic/authorized_import、provider、model、dimension 和精确输入 SHA-256 隔离。相同组织/来源内同一文本可跨 ASIN、文档或查询用途复用数值向量，原文及检索范围仍独立过滤。来源授权缺失时不发送原文，也不返回该原文作为证据。
- 每片最多 2,000 个 UTF-16 字符。短 Review 整条保留；长 Review 优先段落、其次句边界，必要时硬切并保护 Unicode 代理对。不同 Review、ASIN 或站点不拼接。QA 不拆问答，超长返回 `qa_pair_too_long`，保留原文与全文检索。
- 偏移基于 `title + "\n" + content`（无标题时仅 content），返回起止位置、片段原文、文档 hash 和 schema 版本，可核对原文位置。新内容不会替换历史 Agent run 的既有归档。
- 单次 provider 调用 10 秒超时，仅明确 HTTP 429/5xx 最多 3 次尝试；每次尝试独立 callId。查询向量总等待上限 12 秒，超时回退全文。超时或网络失败的计费结果可能未知，不自动重发这种不确定请求。
- 缓存租约 60 秒，持有者 token 阻止过期任务覆盖新结果。成功输入不会在后续重试时重新发送。该机制不能承诺供应商恰好计费一次：崩溃、超时后未持久化的请求，之后人工/新请求重试仍可能再次收费。
- Token 只取 provider 明确报告值，未报告为 null；有效零与缺失分开。费率快照只来自显式配置；缺 usage 或费率时估算为 null。估算不是实际账单，调用记录不含请求正文或响应错误正文。
- 状态明细按 ASIN/业务日期过滤；最近 10 次调用明确仅按组织、来源、provider/model/dimension 过滤，**不按 ASIN 或评论日期过滤**，API 标记 `recentCallsScope=organization_source_profile`，UI 同步说明。
- 自动语义路径最多取 1,000 个分片候选，内存计算 cosine；旧手工向量路径仍最多 1,000 篇文档。每篇只用最高分片参与排序，避免长文重复加分。触及截断时提示缩小范围，未做真实大样本压测。

后台任务在当前 API 进程内执行；索引状态、成功缓存和调用记录持久化，进程重启不会自动恢复未完成任务。需要再次导入或在面板按页重试；未完成索引不会被误用。费用目前独立显示，尚未合并进 Agent 单报告总费用，不能把既有 Agent 模型计量当成包含 Embedding 的完整成本。

## 自动化验证与复现

环境：Windows、Node `v24.14.0`、Vitest `4.1.6`。所有下列命令本轮实际执行成功。全量 **242 个文件 / 1,319 项用例**，较 PR1 增加 35 项；没有真实模型调用。

| 检查 | 实际结果 |
| --- | --- |
| `npm test -- --silent` | shared 74、agent 117、API 837、web 254、desktop 37，全部通过 |
| `npm run build` | 五个工作区构建通过；Vueuse 既有 PURE 注释位置警告，构建成功 |
| API 目录 `npx tsc --noEmit` | 通过 |
| Web 目录 `npx vue-tsc --noEmit` | 通过 |
| `npm run typecheck:scripts` | 通过 |
| `npm run test:openapi-routes` | 4 项通过 |
| `npm run verify:openapi-routes` | 273 条路由 / 278 个 OpenAPI operation，无遗漏或重复 |
| `npm run review:eval` | 旧 72 问合成回归通过，手工向量兼容 |
| `npm run review:eval:embedding` | 新 36 文档 / 72 问自动向量合成链路通过 |
| `npm run agent:eval:routing` | 旧 50 项合成路由全部通过 |
| `git diff --check` | 通过 |

针对性测试包含：乱序响应、缺失/零 usage、错误模型/维度/重复 index、无密钥时默认关闭；批处理与并发；部分成功后仅重试缺失片段；旧 hash 失效；过期租约和不完整发布；429 重试、模糊超时不自动重试；组织/站点/ASIN/来源/日期与连接版本隔离；权限/非法请求；分页总数与明细分离；关闭面板停轮询、提交时取消旧轮询、跨 scope/组织丢弃迟到响应；桌面凭据不传 Agent/crawler。

调试中首次分片测试失败（没有优先段落边界）已修正并重跑通过；首次脚本类型检查暴露 rows 隐式类型，已改显式类型。浏览器脚本首次把折叠区内 textarea 当作可见元素查找，已改为直接核对字段为空后复跑通过。以上不作为当前遗留失败。

## 合成链路对照结果

结果文件：`output/review-embedding-evaluation.json`。用原有 36 篇合成文档/72 条人工编写查询，移除导入向量，启动 loopback HTTP fixture，经生产 HTTP 适配器生成向量、索引和查询。模型名 `synthetic-topic-vector-v2`，12 维正交主题向量；不是学习得到的真实 Embedding。以下是链路回归，**不是模型质量或线上性能证明**。

| 路径 | 问数 | Recall@5 | Recall@10 | MRR@10 | P50 ms | P95 ms | 可读原文/返回引用 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| keyword | 72 | 0.4167 | 0.4306 | 0.3993 | 0.992 | 2.389 | 167/167 |
| semantic | 72 | 1.0000 | 1.0000 | 1.0000 | 5.157 | 10.246 | 216/216 |
| hybrid | 72 | 0.9907 | 1.0000 | 0.9861 | 6.729 | 9.572 | 278/278 |
| hybrid + fixture rerank | 72 | 1.0000 | 1.0000 | 1.0000 | 7.171 | 10.395 | 278/278 |

文档 3 批（16/16/4），加 72 次查询共 75 次本地 HTTP 请求；重复索引新增请求 0。6 项越界组织/站点/ASIN/来源/日期检查，错误 0/6，未触发 provider 请求。语义查询先填缓存，后续 hybrid/重排复用，耗时不可用来比较冷启动性能或宣称生产加速。fixture rerank 仅为确定性测试回调，未接真实重排服务。

引用回跳率只核对当前可读原文、hash 和命中偏移，不等于 Agent 事实支持率。每问费用、Token、费率均保持 null/未知；本地 fixture 未报告 usage，也没有配置费率。真实语义质量对照、人工盲标、真实模型成本/延迟和真实 rerank 对照均未验收。

## UI 演示与证据

使用隔离内存服务：43213 注入明确合成 provider，43214 关闭 provider；SDK 关闭，不触发采集、Agent run 或外部请求。Playwright `1.60.0` 驱动已安装 Edge；Browser 插件不可用，未安装额外浏览器。

1. Agent 中心 → 评论 / QA 证据工作台；选择 synthetic、指定 ASIN/日期，导入两条 Review 和完整 QA，不提供任何向量。
2. 展开“语义索引与调用记录”，核对 3 条已索引、调用 Token/费用未知。
3. 输入 `puddle`，合成映射命中 `My countertop is wet.`，mode=hybrid、origin=generated；再次查询 origin=cache，没有新 callId。展开片段核对原文位置。
4. 改文重新导入，自动更新后旧内容不再命中；切到 authorized_import 返回空范围，不混入 synthetic。
5. 关闭 provider 的独立服务显示覆盖未知、生成按钮禁用，`wet` 按 keyword 检索并解释 disabled 回退。

桌面 1440×1000、手机 390×844 通过，截图已视觉核查；手机 scrollWidth=viewportWidth=390，目标内容无遮挡。相关应用错误 0、warning 0、外部请求 0；登录前两次预期 auth/me 401 单列。原来 4000/5188 服务未停止；已验证 PID 后，仅停止本轮内存 QA 服务。

- [桌面索引截图](E:/AI_Caches/.codex/visualizations/2026/11/05/01a1aa8b-ec0d-7e10-ad9d-48930aa65637/pr2-index-desktop.png)
- [手机自动检索截图](E:/AI_Caches/.codex/visualizations/2026/11/05/01a1aa8b-ec0d-7e10-ad9d-48930aa65637/pr2-hybrid-mobile.png)
- [浏览器验收记录](E:/AI_Caches/.codex/visualizations/2026/11/05/01a1aa8b-ec0d-7e10-ad9d-48930aa65637/pr2-ui-qa.json)
- [隔离服务脚本](E:/AI_Caches/.codex/visualizations/2026/11/05/01a1aa8b-ec0d-7e10-ad9d-48930aa65637/pr2-ui-server.mts) / [交互脚本](E:/AI_Caches/.codex/visualizations/2026/11/05/01a1aa8b-ec0d-7e10-ad9d-48930aa65637/pr2-ui-qa.mjs)；在仓库根目录分别用 `node --import tsx <服务脚本>`、`node <交互脚本>` 复现，需本机 Edge 和空闲 43213/43214 端口。

## 真实状态、未解决项与回滚

UTC 13:02:48 用 `DatabaseSync(..., {readOnly:true})` 和只读事务复查业务库：Review/QA 主表、VOC 标签、Agent run、新增四张向量表均为 0 条。新增表**已存在**，schema 元数据版本 2、更新时间 UTC 12:59:32；不能声称业务库 schema 未初始化。主动的索引/导入/浏览器验证均使用内存库，没有向业务库写入样例；既有开发服务可独立初始化 schema。

| 层级 | 状态 |
| --- | --- |
| 源码、接口、兼容迁移 | 完成 |
| 单元/集成/HTTP fixture/UI | SYNTHETIC_ONLY，通过 |
| 真实模型 + 获授权真实 Review E2E | BLOCKED；无真实原文/授权与本轮实际模型调用 |
| 真实用户质量、采纳、效率与成本收益 | BLOCKED；无真实盲标、用户实验或账单分母 |

下一阶段候选是 PR3 的 VOC 与业务事实编排；本轮没有实施该阶段。真实验收仍需人工提供获授权 Review/QA、采样范围、业务日期与标注查询，并明确批准使用的独立 Embedding 连接。未擅自抓取评论、获取权限/密钥、发送消息或执行经营动作。

回滚优先将 `REVIEW_EMBEDDING_ENABLED=false` 并重启 API，恢复全文/既有手工向量路径；缓存与调用记录可保留审计。撤回代码时仅按本报告 PR2 文件及接线清单处理，保留 PR0/PR1、原始评论、人工标注和历史 Agent 归档。旧版本可忽略新增表，不需要删表或重导原文；禁止使用整树 reset 或清理未提交文件作为回滚。
