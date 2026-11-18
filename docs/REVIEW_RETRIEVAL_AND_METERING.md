# 评论检索与 Agent 计量：实现及验收口径

2026-11-09 PR3 增量：新增 `analyze_review_insights` 工具与 `review_voc_insight` 证据类型，将 PR1 的样本分子/分母统计接入 Agent 规划、确定性事实门禁（新增 `causal_claim_as_fact` 拦截跨源因果断言）及 `review-voc-remediation` 工作流（升级为 `voc-and-retrieval`）；同时将 `search_review_evidence` 触发的 `review_embedding_calls` 汇入单次运行 `AgentRunMetering` 与周期 `AgentRuntimeQuality` 成本统计。详见 [PR3 交付记录](PR3_VOC_AGENT_ORCHESTRATION.md)。

2026-11-05 PR2 增量：增加独立 opt-in 的自动原文/查询向量、分片增量索引、缓存租约及调用记录，保留手工向量路径。默认关闭；本轮仅完成合成验证，未使用真实 Embedding/rerank。接口、配置、费用未知语义、限制和验收见 [PR2 交付记录](PR2_REVIEW_EMBEDDINGS.md)。

2026-11-05 PR1 增量：增加规则/人工 VOC 标签、不可变原文归档和两期样本比较，入口与复现见 [PR1 交付记录](PR1_REVIEW_INSIGHTS.md)。未接入真实模型标签、Embedding 或 Agent 调查编排；已有检索、计量与审批边界继续保留。

2026-11-05 PR0 增量：新增 `GET /api/data-quality/coverage`、只读 `data:coverage` CLI 和评论工作台覆盖视图。Review 工具 envelope 现在另含 `indexFreshness` 和 `businessCoverage`：前者描述入库更新，后者记录评论发表时间及未知的总体覆盖/趋势。保留既有 freshness 语义。最新命令、真实库基线和 PR1 计划见 [REAL_DATA_BASELINE.md](REAL_DATA_BASELINE.md)。

2026-11-04。对应原始远端文档 PR3–PR6。用户明确选择“先用合成数据开发导入与检索链路”。本轮使用内存/临时测试库，没有抓取评论、读取密钥、调用真实模型或写入业务数据库。

## 使用入口

Agent 中心 → 对话 → 右侧“评论 / QA 证据工作台” → 展开导入 → 填入合成样例 → 导入并更新索引 → 检索原文。

示例包含两个 Review、一个 QA 和明确标记的合成向量。查询向量留空时尝试已启用连接的自动查询向量，无服务或完整索引则回退全文检索并显示提示。检索成功后，“用当前问题研究评论”沿用这次检索的站点、ASIN、来源、日期和查询向量，走已有 Agent 运行入口；模型调用仍受现有 SDK 开关/连接配置约束。

已完成报告中的“查看原文”读取本次运行成功工具的归档，展示原始内容、日期和来源。后来重新导入更新原文，不会改写旧报告引用的内容。合成来源显示开发标记，不能生成真实执行提案。

## 导入与来源

- `POST /api/review-documents/import`：需要 `manage_data_sources`，每批最多 100 条；事务内去重更新，失败整批回滚。
- JSON：`format=json`，`documents` 为数组。CSV：`format=csv`，`csv` 为带表头的字符串，字段名与 JSON 文档一致。
- 批次必须提供 `sourceType`（synthetic / authorized_import）和 `sourceReference`。已授权导入还必须提供 `authorizationReference`；这只是授权依据记录，不表示软件已审定外部权利。
- 文档必填：`marketplace`、`asin`、`externalId`、`reviewedAt`、`content`。可选 `documentType=review|qa`、`title`、`rating`、`embedding={model,vector}`。日期校验真实日历；向量必须有限、非零，最多 4096 维。
- 唯一键：组织 + 站点 + ASIN + 类型 + 来源类型 + 外部 ID。重复导入更新原文、来源和 SHA-256 内容版本；未提供新向量时清空旧向量，避免改文后继续使用过期向量。
- `GET /api/review-documents`、`GET /api/review-documents/:id`：组织范围内读取。列表/检索默认只读 authorized_import，合成来源须显式选择。
- `POST /api/review-documents/rebuild-index`：管理员维护接口，通过 FTS5 rebuild 从主表重建索引。插入、更新、删除触发器同步外部内容索引；中文分词写入 search_text，英文仍支持 BM25。

## 检索与证据

`POST /api/review-documents/search` 读取原文，viewer 可用；自动向量启用时可写缓存及调用审计，不修改业务原文。例：

```json
{
  "marketplace": "amazon.com",
  "asins": ["B0SYNTH001"],
  "sourceType": "synthetic",
  "query": "leaking lid",
  "mode": "hybrid",
  "queryEmbedding": { "model": "synthetic-demo-3", "vector": [1, 0, 0] },
  "limit": 10
}
```

支持日期、文档类型、最高星级筛选。所有路径在计算前限定组织、站点、ASIN 和来源；QA 无星级，指定最高星级时不会作为低星评论计入。

| 路径 | 行为 |
|---|---|
| keyword | 参数化 FTS MATCH，BM25 分值升序，最多 200 个候选 |
| semantic | 同模型/同维度向量的余弦相似度，排除非正相关候选，最多 200 个结果 |
| hybrid | 两组候选按 RRF `1/(60+rank)` 融合，稳定按 ID 打破同分 |
| optional reranker | 服务构造器接收可选回调；只允许重排实际传入的候选，拒绝重复/越范围 ID 和非有限分值 |

语义候选先按范围读取最多 1000 条（自动索引为分片，手工向量为文档），截断返回 `candidateTruncated` 和缩小范围提示。自动查询不可用时返回实际 keyword 模式与原因；hybrid 范围内没有匹配语义候选也明确回退。已提供自动生成适配器，默认关闭，尚未验证真实供应商与真实重排服务。

`search_review_evidence` 已进入严格工具 schema、规划、SDK 和 OAuth 后端。模型工具不能提供向量或切换来源；来源和可选 `reviewQueryEmbedding={query,model,vector}` 来自运行请求的 freshness 上下文，只有查询文本完全相同才使用该向量。`review_text` 数据集使用导入观察时间判断语料新鲜度，评论发布日期单独用于日期范围校验。

输出 v2 新增 `textFacts=[{evidenceId,quote}]`，数值事实仍使用 facts。文本事实要求引用指向本次成功工具的评论记录，quote 是原始标题或正文中 4–1000 字符的精确片段；错误片段、来源或范围会被拒绝。事实正文由已核验片段生成，不保留模型自由发挥的事实措辞；这不证明总体主题占比或因果关系。

`GET /api/agent/runs/:id/evidence?kind=review_document&id=<canonical-id>` 从运行归档回跳，按组织检查权限。引用版本包含记录 ID、站点、ASIN、发布日期与内容 hash；归档冲突返回 409，不任选一个版本。

## 工作流暂停与恢复

复用 `review-voc-remediation`，API 为其补入 review-evidence 检索节点及原文整理节点。

```json
{
  "workflowId": "review-voc-remediation",
  "triggerType": "manual",
  "input": {
    "marketplace": "amazon.com",
    "asins": ["B0SYNTH001"],
    "sourceType": "synthetic",
    "query": "leaking lid"
  }
}
```

通过已有 `POST /api/agent-os/workflows/execute` 创建。缺数据时为 WAITING，导入后调用 `POST /api/agent-os/workflows/runs/:id/resume`，恢复前重新检索；仍缺数据/语料过期则返回 409。检索通过后进入已有人工审批，批准后完成复盘计划。合成流程不落真实行动提案或业务记忆。

当前研究节点是 retrieval-only 原文整理，明确保留主题占比、趋势和原因未验证的边界。自营 VOC 的原有规则评分不被替换，其他工作流仍使用原有数据质量门禁。

## Token、费用与反馈

SDK 从 rawResponses.usage 记录输入、缓存输入、输出及总 Token；OAuth 从 bundled Codex 0.146.0 的 thread/tokenUsage/updated.total 读取累计快照。重复通知不累加，重试/回退以不同 callId 分开计量。失败/取消保留已报告的部分用量；没有报告就保持未知。

安装的 Agents SDK 0.14.3 在服务端缺 usage 时可能产生默认零计数，因此默认零不当成已知零；只有明确的原始 usage 或有效计数才进入统计。当前没有真实调用核对覆盖率。

`AGENT_MODEL_PRICING_JSON` 为精确模型 ID 到以下字段的 JSON 映射：inputUsdPerMillion、cachedInputUsdPerMillion、outputUsdPerMillion。由使用者填写其服务商核实费率，默认 `{}`。API 在 model.started 时保存费率快照；费用按非缓存输入、缓存输入与输出分别估算。缺缓存分解、用量不完整、未知费率或 OAuth 订阅均保持未计价；不是实际账单。

运行详情和审计增加 metering。E2E 使用 createdAt 至 completedAt，止于报告完成、失败或取消，不包含后续人工审批和任务跟进；modelPhaseDurationMs 是整个模型代理阶段，包含其工具等待时间，不能称为纯模型计算时间。toolDurationMs 是每次工具尝试耗时之和，不与模型阶段简单相加。

`GET /api/agent/quality?days=7|30|90` 按运行创建时间选取 UTC cohort，遍历完整分页：

- 根提案合并所有修改版本；采纳/驳回分母为已有最终 approve/reject 决策的根提案，修改率分母为所有根提案。未决提案单独可见。
- 驳回可记录 reason；缺失原因归为“未填写”。API 修改也可保存 reason，历史审批记录保留。
- 任务复盘仅关联该 cohort、该组织且 sourceType=agent_run 的任务，不与旧 AiRun 的同号 ID 混算。
- 空分母、缺失用量/耗时返回 null；窗口结束后的审批/复盘不计入。页面展示 E2E P50/P95、采纳、修改、驳回原因及复盘确认率。

## 离线验收

```powershell
npm run review:eval
npm run agent:eval:routing
npm test -- --silent
npm run build
npm run typecheck:scripts
npm run test:openapi-routes
npm run verify:openapi-routes
```

评测命令只使用内存数据库，输出在 output，不访问真实模型。

检索数据集 synthetic-review-retrieval-v1：36 个人工编写文档、72 个问题，使用正交主题合成向量和确定性测试重排器。2026-11-04 本机结果：

| 路径 | Recall@5 | Recall@10 | MRR@10 | 返回引用可读取率 |
|---|---:|---:|---:|---:|
| keyword | 0.417 | 0.431 | 0.399 | 1.000 |
| semantic | 1.000 | 1.000 | 1.000 | 1.000 |
| hybrid | 0.991 | 1.000 | 0.986 | 1.000 |
| hybrid + test reranker | 1.000 | 1.000 | 1.000 | 1.000 |

完整逐题结果：output/review-retrieval-evaluation.json。该合成向量刻意编码主题，不能据此推断真实 Embedding、重排模型、真实用户检索质量或业务改善。hybrid 不保证优于每条单独路径。

分类集 synthetic-routing-regression-v1 有 50 个编写标签，输出 output/agent-routing-evaluation.json，包括混淆矩阵与逐题结果。当前 50/50 符合标签，只证明回归样本，不代表真实问句准确率。修补覆盖差评/为什么问句、报告作为调查对象的语境、大小写 ASIN，以及把 COMPETITOR 等普通十字母词当成 ASIN 的问题；对话默认改为自动识别。

后端合成回归覆盖：导入/去重/事务回滚、FTS 更新重建、中文与语法字符、组织/市场/ASIN/来源/日期/星级隔离、向量模型/维度、零相似度、RRF/回退/越界重排、逐字引文、旧报告存证、工作流等待/恢复、viewer 只读权限、分页计量、提案版本合并和任务来源冲突。

Playwright 使用只监听 127.0.0.1 的临时内存服务验收了样例导入、检索及归档原文回跳，未调用模型。证据保留在 output/playwright；不是安装包或真实运营环境验收。

## 依赖核实来源

- [OpenAI Agents results](https://developers.openai.com/api/docs/guides/agents/results)：原始模型响应与诊断数据。具体用量结构同时核对本地 SDK 类型/实现。
- [Codex app-server](https://learn.chatgpt.com/docs/app-server)：token usage 通知和按安装版本生成协议 schema。本轮直接从 bundled 0.146.0 生成 JSON schema，没有启动登录或模型调用。
- [SQLite FTS5](https://www.sqlite.org/fts5.html)：external-content 触发器、BM25 排序与 rebuild。当前 Node v24.14.0 / SQLite 3.51.2 的内存 FTS5 已实测；Electron 安装包仍需单独验收。
