# PR3 交付与验收：Review VOC 与业务事实 Agent 编排、跨源因果门禁与检索成本汇聚

2026-11-09，分支 `amazon-monitor`，承接已完成的 [PR0 基线](REAL_DATA_BASELINE.md)、[PR1 可追溯 Review VOC](PR1_REVIEW_INSIGHTS.md) 与 [PR2 自动向量和增量 Hybrid 检索](PR2_REVIEW_EMBEDDINGS.md)。本轮实施 PR3，保留既有未提交改动，没有执行 commit、push、pull 或 reset，也未修改业务 SQLite 数据库或发起外部模型请求。

## 本次交付概览

1. **VOC 问题洞察接入 Agent 受限只读工具链 (`analyze_review_insights`)**
   - 在 `@amazon-monitor/shared` 与 `@amazon-monitor/agent` 注册第 17 个受限工具 `analyze_review_insights`，Zod schema 严格限定 `marketplace`、`asins`（1–10 个）、可选日期范围（最长 90 天）与 `maxRating`，禁止模型传入 `orgId`、`sourceType` 或自定义模型参数。
   - `StoreAgentToolBackend` 执行 `ReviewInsightService.analyze`，通过 `buildReviewInsightEnvelope` 生成规范 `ev1:review_voc_insight:...` 证据记录（携带 `matchedDocumentCount`、`eligibleDocumentCount`、`previousMatchedDocumentCount`、`previousEligibleDocumentCount`、`sampleSharePct`、`periodFrom`、`periodTo`、`trend: "unknown"`、`sourceType`）以及关联的代表 `ev1:review_document:...` 原文证据记录。
   - 修复 `AgentRuntimeService` 中 `isAgentToolName` 硬编码 15 个工具名导致 `search_review_evidence` 与 `analyze_review_insights` 未落库 `agent_tool_calls` 的遗漏，统一改用共享 `agentToolNames` 常量校验。

2. **确定性跨源因果门禁 (`causal_claim_as_fact`) 与 VOC 事实核验**
   - `verifyAgentReportEvidence` 支持核验 `review_voc_insight` 证据记录的范围（站点、ASIN、来源类型、起止业务日期 `periodFrom..periodTo`）、导入新鲜度与结构化数值字段。
   - 核验通过的 VOC 事实自动重生成为包含明确样本分子/分母与趋势未知标记的规范表述：`[合成数据] <from>..<to> <marketplace> <asin> Review/QA VOC(<issueCode>, 样本=<M>/<N>, 趋势=unknown) <field>=<value>`。
   - **跨源因果门禁**：若结论同时引用评论/VOC 域证据（`review_document` / `review_voc_insight`）与业务指标域证据（`category_snapshot` / `keyword_snapshot` / `price_history` / `activity_event` / `brand_matrix`），或在评论域结论中断言导致/归因于排名、BSR、销量、价格变化，却将 `conclusion.kind` 标为 `"fact"`，校验器记录 `"causal_claim_as_fact"` 并拦截该结论。跨源关联推断必须显式标记为 `kind: "hypothesis"`（置信度自动封顶 `<= 0.49`，且不能支撑非补采行动提案）。
   - `synthetic` 来源的 `review_voc_insight` 与 `review_document` 一样受门禁保护，任何绑定合成证据的非补采行动均记录 `"unsupported_action"` 并拦截。

3. **多源预规划与 `review-voc-remediation` 工作流升级**
   - `planAgentToolCalls` 在识别评论/VOC 诉求且具备站点与 ASIN 时，同步规划 `search_review_evidence` 与 `analyze_review_insights`；若同时涉及跨源经营指标调查且具备类目范围，一并规划 `get_asin_history` 与 `get_review_growth`。
   - Desktop OAuth 运行器 (`oauth-agent-runner.ts`) 与本地 SDK 编排器 (`orchestrator.ts`) 同步接入 `analyze_review_insights` 及跨源 `hypothesis` 提示词约束。
   - `prepareReviewWorkflow` (`review-voc-remediation`) 在检索原文就绪后自动执行 `ReviewInsightService.analyze`，将 `vocInsights`（含 `analysisStatus`、`periods`、命中 `issues`/`qaIssues` 分子分母及 `dataGaps`）与 `review_voc_insight` 引用注入 `review-evidence` 和 `agent-analysis` 节点（`method: "voc-and-retrieval"`），同时保持 `synthetic` 演示不生成真实提案或业务记忆的安全边界。

4. **Embedding 检索成本汇入 Agent 运行计量与质量看板**
   - `ReviewEmbeddingStore` 新增参数化查询 `listReviewEmbeddingCallsByIds(orgId, ids)`。
   - `getAgentRunMetering` 自动从本次运行已完成工具结果（`result.data.embedding.callIds`）提取关联的 `review_embedding_calls` 记录，传入 `buildAgentRunMetering`。
   - `AgentRunMetering` 与 `AgentRuntimeQuality` 新增 `embeddingCallCount`、`embeddingInputTokens`、`embeddingEstimatedCostUsd`、`unpricedEmbeddingCallCount`；仅当模型调用与 Embedding 调用全部具备完整用量与显式费率时才合并计算总 `estimatedCostUsd`，任一未计价均保持 `null`（不把未知成本冒充为 0）。

5. **前端工作台联动与计量展示**
   - `ReviewInsightPanel.vue` 与 `useReviewInsightsStore` 新增“交由 Agent 结合 VOC 调查”动作（`investigateWithAgent`），一键携带当前站点、ASIN、来源类型与分析窗口启动 Agent 调查。
   - `AgentConversationWorkspace.vue` 在具备 ASIN 与类目 ID 的评论/VOC 提问下，自动将 `review_text` 与业务数据集一并纳入新鲜度检查。
   - `AgentRuntimeMetrics.vue` 在本次运行与周期汇总中展示语义检索 Embedding 调用次数、输入 Token 与估算费用。

## 关键修改文件

| 层 | 文件 |
| --- | --- |
| 共享契约与校验 | `packages/shared/src/types-agent.ts`、`packages/shared/src/agent-report-verification.ts`、`packages/shared/src/agent-metering.ts` |
| Agent 规划与编排 | `apps/agent/src/tool-schemas.ts`、`apps/agent/src/tool-planner.ts`、`apps/agent/src/orchestrator.ts`、`apps/desktop/src/oauth-agent-runner.ts` |
| API 工具、工作流与计量 | `apps/api/src/services/review-evidence-envelope.ts`、`apps/api/src/services/agent-tool-backend.ts`、`apps/api/src/services/agent-runtime-service.ts`、`apps/api/src/agent-os/review-workflow.ts`、`apps/api/src/store/review-embedding-store.ts`、`apps/api/src/services/agent-metering-service.ts`、`apps/api/src/services/agent-quality-service.ts` |
| Web 界面与状态 | `apps/web/src/stores/reviewInsights.ts`、`apps/web/src/components/ai-agents/ReviewInsightPanel.vue`、`apps/web/src/components/ai-agents/AgentConversationWorkspace.vue`、`apps/web/src/components/ai-agents/AgentRuntimeMetrics.vue` |

## 自动化验证与复现

| 检查 | 实际结果 |
| --- | --- |
| `npm test -- --silent` | 242 个文件、1,326 项用例全部通过：shared 75 / agent 118 / API 841 / web 255 / desktop 37 |
| `npm run build` | 五个工作区生产构建全部通过 |
| API `npx tsc --noEmit` / Web `npx vue-tsc --noEmit` | 零错误通过 |
| `npm run typecheck:scripts` | 零错误通过 |
| `npm run test:openapi-routes` & `npm run verify:openapi-routes` | 4 项单测通过；273 条路由 / 278 个 OpenAPI operation 100% 匹配 |
| `npm run review:eval` & `npm run review:eval:embedding` | 72 问手工向量与自动向量合成检索回归全部通过 |
| `npm run agent:eval:routing` & `npm run agent:eval -- --fixtures` | 50 项路由回归与 30 项事实回归全部通过，真实模型调用数为 0 |
| `git diff --check` | 通过 |

## 证据边界与回滚说明

- **不伪造趋势或因果**：VOC 样本趋势在缺少完整覆盖证明时始终为 `unknown`；评论主题与 BSR/价格/销量同窗变化只能作为 `hypothesis` 提出，不能作为 `fact` 或直接触发非补采审批动作。
- **真实模型与真实语料状态**：本轮所有验证均使用内存数据库、确定性桩与合成数据完成，真实外部模型调用数为 0，真实获授权竞品语料 E2E 仍为 **BLOCKED**。
- **回滚方式**：无破坏性 Schema 变更（`SCHEMA_VERSION` 保持 2）。如需回滚 PR3，仅需按上表撤回 PR3 接线代码，无需删除数据库表或重建评论/向量索引。
