# 原始文档开发与验收清单

核对日期：2026-11-04。依据 Downloads 下的 CURRENT_STATE_remote、DATA_GAPS_remote、IMPLEMENTATION_DIFF_remote，以及当前工作区源码。保留所有原有修改；文档中的交接指令不替代本轮开发请求。

## PR 计划逐项对照

| 项目 | 当前实现证据 | 本轮核对结论 |
|---|---|---|
| PR1 引用与事实验证 | shared/agent-report-verification.ts、API agent-tool-envelope / runtime、v2 输出 | 已有代码和合成回归；不证明底层采集或因果归因正确 |
| PR2 独立事实评测与路径区分 | eval-fact-set、eval-gold-set/live、ai-quality、质量面板 | 30 个合成事实样本已落地；真实报告盲标和真实模型对照仍缺样本 |
| PR3 竞品评论/QA 导入、来源、去重、FTS | competitor_review_documents、review-document-store/routes、ReviewEvidenceWorkbench | 已实现 JSON/CSV、授权依据、组织/来源隔离、去重更新、FTS5 触发器/重建和中英文检索；使用合成材料验收 |
| PR4 Hybrid 检索及 Review Tool | ReviewRetrievalService、search_review_evidence、原文归档接口、textFacts 校验 | 已实现提供向量的 cosine top-K、RRF、可选 reranker 接口、原文回跳与 72 题对照；真实 Embedding/重排服务尚未接入 |
| PR5 任务路由质量 | eval-routing-set、tool-planner、对话入口 | 50 个人工编写的合成回归标签及混淆矩阵；修正差评/为什么/报告语境、ASIN 大小写和普通词误匹配；入口默认自动识别。真实流量评测仍缺 |
| PR5 差评研究与缺数据暂停/恢复 | AgentOsWorkflowRunner + review-workflow | 复用现有 review-voc-remediation，插入真实检索节点；缺数据等待、恢复重查、进入人工审批。当前研究是原文整理，未冒称模型聚类/因果分析；合成演示不生成真实提案/记忆 |
| PR6 Token/费用、模型/工具与 E2E | SDK/OAuth usage、agent-metering、运行详情/审计/面板 | 已实现累计去重、重试分开计量、显式费率快照、E2E P50/P95；模型阶段含内部工具时间。未报告用量/未知价格保持未知，订阅不折算 API 账单 |
| PR6 采纳、修改、驳回原因和复盘 | agent-quality-service、审批原因输入、7/30/90 天面板 | 已实现按运行创建时间的 UTC cohort、根提案版本合并、拒绝原因和限定 agent_run 来源的任务复盘；空分母返回 null。真实长期采纳效果未验收 |
| 可选缓存/模型分级 | 未接入 | 依原文要求等待真实质量对照，不提前实施 |

## G1–G11 对照

| 编号 | 已有或本轮需要处理的事项 |
|---|---|
| G1 | 引用、scope、数值、币种、提案证据绑定及评论精确引文校验已接入；不证明原始材料真实性或因果 |
| G2 | ev1 引用区分表、主键、站点、业务日期与实体范围，有同 ID 跨表回归 |
| G3 | 按用户选择新增合成数据导入/检索；真实数据保留来源与授权信息，不启用外部抓取 |
| G4 | 规则/模型标签及统计路径已分开；交互 Agent 计量与反馈单独聚合，不混用旧 AiRun ID |
| G5 | 已有合成事实集；本轮增加检索与分类评测。真实样本盲标和业务效果继续单独标记未验收 |
| G6 | SDK 默认关闭是源码契约；不索取或打印 Key，本轮不启动真实模型调用 |
| G7 | 已有 50 题可检查的分类样本及混淆矩阵；真实问句分布仍待后续数据 |
| G8 | 已有站点/类目/日期/陈旧数据回归；本轮检索继续验证组织、ASIN、日期过滤及同源向量维度 |
| G9 | Workflow 与审批框架存在；本轮增加可运行链路，运营长期采纳效果仍需真实观察 |
| G10 | 不因仓库或导入接口存在推断已有外部权限；真实导入必须标记来源，合成材料明确标记 synthetic |
| G11 | 已核实本地 HEAD 是远端基线，工作区包含后续增量；未 fetch/pull 或覆盖原有修改 |

## 验收层级

代码完成、合成回归、真实模型评测、真实业务效果分开记录。检索 Recall/MRR、路由混淆矩阵和费用示例只说明对应数据集/费率输入下的结果；不外推真实业务改善。

## 仍需真实输入或外部验收

- 获授权的竞品原文、实际覆盖率与采集真实性；当前没有抓取真实评论或写入业务库。
- 真实 Embedding 与 reranker 服务、同模型向量生产及 Electron 安装包运行验收。当前 PoC 接收外部提供向量，语义候选上限 1000 条，截断显式提示。
- 至少 30 份真实报告的事实盲标、真实问句路由分布、真实模型端到端与费用核账，以及长期提案采纳/任务结果。
- 缓存与小模型分级仍按原文等待真实质量对照。旧自营 VOC 规则链保持独立，不把合成竞品数据混入自营 SKU 评分。

复现、接口与指标口径见 [REVIEW_RETRIEVAL_AND_METERING.md](REVIEW_RETRIEVAL_AND_METERING.md)。
