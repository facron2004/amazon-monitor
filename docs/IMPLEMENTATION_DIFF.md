# 本轮实施文件

本轮在现有 Agent 结构上补充证据完整性与查询范围约束，并在 API 创建行动提案前复核已存档的工具证据。没有新增数据库表、外部数据源或独立 Agent 服务。

| 文件 | 改动 |
|---|---|
| `apps/agent/src/evidence-validation.ts` | 校验输出引用是否来自工具结果；规范化引用元数据；提供空结论的安全降级结果 |
| `apps/agent/src/evidence-validation.test.ts` | 覆盖无效证据 ID、伪造快照引用、引用元数据规范化和降级结果 |
| `apps/agent/src/orchestrator.ts` | 累积本次运行可见证据；校验失败时只请求一次修复后降级；缺少站点/类目或没有匹配数据时不生成事实结论 |
| `apps/agent/src/tool-schemas.ts` | ASIN 历史与价格/活动/Review 查询、竞品比较要求站点和类目；竞品比较的类目范围必填 |
| `apps/agent/src/tool-planner.ts` | 仅在站点和类目范围完整时规划 ASIN 历史及竞品比较 |
| `apps/agent/src/output-schema.ts` | 允许表示“没有可支持结论”的空结论报告，单条事实仍必须有引用 |
| `apps/agent/src/orchestrator-planning.test.ts` | 覆盖 ASIN 范围缺失时降级完成 |
| `apps/agent/src/orchestrator-retry.test.ts` | 覆盖工具证据进入引用验证注册表 |
| `apps/agent/src/output-schema.test.ts` | 覆盖空结论降级报告 |
| `apps/agent/src/tool-planner.test.ts` | 覆盖缺范围时不规划比较，以及完整范围下的参数契约 |
| `apps/agent/src/tool-schemas.test.ts` | 覆盖 ASIN 查询和比较的范围校验 |
| `apps/api/src/services/agent-tool-backend.test.ts` | 覆盖同组织跨站点、跨币种快照不会混入单一类目比较 |
| `apps/web/src/components/ai-agents/AgentConversationWorkspace.vue` | 提示 ASIN 趋势和对比需要填写类目 ID |
| `apps/api/src/services/agent-report-verifier.ts` | 从本次成功工具调用的存档结果核验报告引用、规范化引用元数据；冲突或缺失引用时生成无结论、无行动的降级报告 |
| `apps/api/src/services/agent-report-verifier.test.ts` | 覆盖伪造引用、失败工具调用、重复引用、冲突 ID 和无结论行动的处理 |
| `apps/api/src/services/agent-runtime-service.ts` | 在创建行动提案前调用 API 引用校验器；失败时记录事件并阻止提案 |
| `apps/api/src/services/agent-runtime-service.test.ts` | 覆盖 API 对无效引用的拦截和有效引用的规范化后提案 |

## M1 增量开发（2026-11-04）

本地 HEAD 与远端基线相同，但以上存在性门禁等修改已经在工作区。此次保留并接着实现文档第一批 PR1/PR2；附件中的只读交接示例不替代本轮开发请求。

| 文件/模块 | 本次增量 |
|---|---|
| `packages/shared/src/types-agent.ts`、`agent-report-verification.ts` | 证据来源元数据、结构化事实、v2 报告及 API/评测共用的确定性校验 |
| `apps/api/src/services/agent-tool-envelope.ts`、`agent-tool-backend.ts` | 规范引用，保留跨表来源和 Review 数量记录身份；完整证据存档与有界模型上下文 |
| `apps/api/src/services/agent-report-verifier.ts`、`agent-runtime-service.ts` | 在创建提案前校验运行及请求 scope、日期、字段、币种和新鲜度，记录错误计数并保存核验后的聊天摘要 |
| `apps/agent/src/output-schema.ts`、`orchestrator.ts`、`tool-planner.ts` | v2 模型契约与结构化事实提示；向模型提供可核对的记录 |
| `apps/desktop/src/oauth-agent-runner.ts` | OAuth 模型路径使用同一事实契约；最终仍由 API 门禁裁决 |
| `apps/agent/src/eval-fact-set.ts` 及测试 | 30 个显式合成标注样本和同数据集 baseline/improved 对照 |
| `apps/agent/src/eval-gold-*.ts` | 独立事实指标、错误分类、运行路径与 E2E 耗时，离线 CLI 不需要凭据 |
| `apps/api/src/services/ai-quality.ts`、shared AI 类型及 OpenAPI | 规则/模型配置路径分别聚合运行和反馈 |
| `apps/web/src/components/ai-agents/` | 展示报告完整性、待验证假设及规则分析标签和分组统计 |

新增回归覆盖同工具跨表同主键、错误 BSR、跨市场/类目/ASIN、伪造引用、正文数字冲突、无币种价格、陈旧实体被新同类记录掩盖、partial 提案门禁和错误摘要存档。

## 后续边界

- M2（PR3/PR4）：竞品 Review/QA 的获授权数据来源尚未确认，未新增数据表、FTS、Embedding 或重排。缺正文时明确证据不足，不从 Review 数量编造评论主题。
- M3（PR5/PR6）：需要真实问句误分流、真实模型及用户反馈样本，再调整路由、Workflow 和成本策略。本轮不填充不存在的 Token/成本/业务效果数据。
- M1 阶段的剩余项中，提案证据绑定、运行创建幂等及整次运行时限已在下节继续实现；Token 用量和成本仍待接入。现有审批执行幂等边界保持不变。
- 本轮没有创建新服务、迁移主库、启动真实采集、调用真实账户或提交代码。

## 执行可靠性增量（2026-11-04）

本批继续完成无需外部数据来源的可靠性缺口，没有接入竞品正文、真实模型或外部账户。

| 模块 | 改动与边界 |
|---|---|
| shared Agent 类型、API agent schema/db/store/mappers | 兼容加列：运行请求键、请求指纹和提案证据 JSON；唯一索引按组织/用户/会话/键隔离。旧记录继续可读 |
| API Agent 创建路由 | 规范输入/任务类型/freshness 后由服务端计算 SHA-256 指纹；202 表示新运行，200 表示重放，409 表示键被用于另一请求 |
| AgentRuntimeService / Store claim | 仅从 created 原子领取运行；重复派发不会重复调用模型；未派发的 created 记录可由同键重试继续启动 |
| Web Agent workspace store / api-agent.ts | 重试沿用请求键，详情刷新失败也保留；成功后的主动再次提交生成新键。阻止同时提交并按 run ID 去重本地消息与列表 |
| 模型输出契约、shared checker、运行完成持久化 | 非补采行动必须自带事实引用；按本提案绑定的记录核对目标和数字。规范化引用后保存到 Proposal；补采可无证据 |
| Proposal 修改与审批视图 | 新版本和内容更新清空当前证据绑定；状态更新保留绑定。旧版本保留原引用，页面明确显示修改后尚未关联证据 |
| Agent config、API runtime、desktop process environment | AGENT_RUN_TIMEOUT_MS 默认 600000，范围 1000–1800000；覆盖证据工具和模型生成，到报告完成/待审批即清除。超时记录 run.timed_out，标记 failed，关闭运行中工具并请求中断；迟到完成不能生成提案 |

新增回归：同键重试/并发重放、请求或范围冲突、组织与会话隔离、无键兼容、原子领取、旧库重复升级、证据保存与人工改版、API/desktop 超时、成功/取消清理、迟到输出、前端不确定请求重试与重复点击。配置只进入桌面 API 进程，由该进程统一管理两条执行路径的时限。

本批仍未实现 Token/费用计量、真实问句路由优化或 Review RAG；这些未以合成指标代替真实验证。

## PR3–PR6 落地增量（2026-11-04，后续批次）

用户已选择先用合成数据开发评论链路。本批实现了上一节待办中的可离线开发部分，仍未开展真实模型/业务验收。

| 模块 | 改动 |
|---|---|
| shared review types / API schema/store/routes | 独立 competitor_review_documents；JSON/CSV 导入、来源/授权依据、去重更新、版本 hash、FTS5 同步和重建、组织与来源隔离 |
| review-retrieval-service | BM25、外部提供向量的 cosine top-K、RRF、可选重排回调；限定模型/维度，拒绝越界重排，缺向量回退和候选上限可见 |
| Agent tools / runtime / desktop bridge | search_review_evidence 与 review_text；来源和查询向量绑定用户运行上下文，模型不能自行构造向量或切换来源 |
| shared verifier / output schema / archived evidence route | textFacts 逐字核对、评论 scope/source 检查、合成提案拦截；原文回跳读取运行归档，保留旧内容版本 |
| Web reviewDocuments store / workbench / conversation | 样例导入检索、同问题进入研究、原文展示、来源标记与异步结果失效；任务类型默认自动识别 |
| API Agent OS review-workflow | 复用既有模板，缺原文 WAITING、恢复重新检索、人工审批；合成流程不创建真实提案/业务记忆，当前分析明确为原文整理 |
| Agent SDK / Codex app-server / shared metering | 用量累计快照去重、重试单独计量、明确未知/部分用量；显式费率按调用存证，OAuth 不推算 API 费用 |
| API agent-quality-service / approval routes / metrics panel | 7/30/90 天 UTC cohort、根提案版本合并、驳回原因、限定来源的任务复盘、E2E P50/P95；空分母 null |
| offline evaluation / OpenAPI | 72 题合成检索对照、50 题合成分类混淆矩阵，新增 7 个接口并校验覆盖 |

全量单测 **1234 个用例 / 230 个文件通过**；生产构建、独立类型检查、脚本类型检查及 4 项 OpenAPI 契约通过。Playwright 在临时内存服务上实际完成导入、检索和归档原文查看。没有改业务库或调用真实模型。

真实评论授权与覆盖、真实 Embedding/reranker 服务、盲标报告与问句、真实费用核账、安装包和长期业务效果仍未验收。完整接口、口径、复现命令见 REVIEW_RETRIEVAL_AND_METERING.md，逐项状态见 IMPLEMENTATION_CHECKLIST.md。
