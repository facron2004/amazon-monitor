# Agent 金标与事实校验评测

下文真实金标流程顺序调用已安装 Electron 内的真实 Agent，不直接读取 OpenAI API Key，
也不以 mock 或评分器单测代替模型结果。

## 前置条件

1. 在 Agent 中心通过 Windows safeStorage 保存真实 OpenAI API Key，或完成 ChatGPT OAuth。
2. 关闭应用后，用内部验收开关重新启动：

   ```powershell
   $env:AGENT_SDK_ENABLED = "true"
   Start-Process "E:\Program\Amazon\release\electron\win-unpacked\Amazon Monitor.exe"
   ```

3. 确认应用已登录且 Agent 中心显示 API、Agent、Crawler 均为 running。

## 运行 30 题

不要把登录密码或 API Key 写进命令行参数。先通过安全输入将登录密码放入当前
PowerShell 进程的临时环境变量：

```powershell
$securePassword = Read-Host "Amazon Monitor password" -AsSecureString
$credential = [pscredential]::new("admin", $securePassword)
$env:AGENT_EVAL_PASSWORD = $credential.GetNetworkCredential().Password
npm run agent:eval
```

运行器会在当前组织内自动选择：

- 一个启用类目；
- 同站点的一个启用关键词；
- 十个有效竞品 ASIN；
- 两个已观察品牌。

也可复制并填写 `docs/agent-gold-scope.example.json`，然后运行：

```powershell
npm run agent:eval -- --scope docs/agent-gold-scope.example.json
```

结果写入 `output/agent-gold-evaluation-<timestamp>.json`，包含每题运行 ID、
终态、错误、完整审计导出、五项指标、目标判定和实际评估范围。任务严格串行，
单题失败会被计入结果并继续下一题；单题等待超时会先请求取消对应 Agent 运行，
再继续下一题，避免留下并发运行。

## 人工复核

高优提醒有效率和任务恢复率不能由模型自行给自己打分。首次运行后，将报告中的
`scope` 保存为新的 scope JSON，并根据运行审计填写：

- `anomaly-03`、`patrol-01` 的 `alertValid`；
- `price-04`、`keyword-04`、`review-03`、`patrol-02` 的
  `recoverySucceeded`。

未完成这些标注或任一 PRD 指标未达标时，命令退出码为 `2`；认证、网络或配置
错误退出码为 `1`；仅在标注完整、原指标达标且事实评测有样本、无验证失败时退出码为 `0`。旧报告的非空引用数组不能替代新版事实验证。

完成后清除当前进程中的临时密码：

```powershell
Remove-Item Env:AGENT_EVAL_PASSWORD
```

## 2026-08-01 正式运行记录

最新正式运行使用安装包内的真实 OAuth Agent，逐题串行、单题窗口 `600000ms`，共 30 题；报告为
`output/agent-gold-evaluation-exe-formal-strict-2026-08-01.json`。30 题均有终态，预期工具均已完成，
data support `100%`、unsupported deterministic `0%`、tool success `100%`。

运行时新增了确定性 preflight：根据请求先收集只读证据、限制模型可见工具集合，并把每个计划工具的
缺失/陈旧状态合并回最终 freshness。这样候选范围缺证据时会降级为 `missing`，置信度上限 `0.49`，
只留下 `recollect`。

人工复核范围保存在 [`agent-gold-scope-formal-2026-08-01.json`](agent-gold-scope-formal-2026-08-01.json)，
标注后的派生报告为 `output/agent-gold-evaluation-exe-formal-strict-annotated-2026-08-01.json`：

- `anomaly-03` 未输出高优确定性异常，freshness 缺失且仅保留补采，记为 `alertValid=true`；
- `patrol-01` 的高优行动均有类目/关键词/价格/评分证据并受审批保护，记为 `alertValid=true`；
- `price-04`、`review-03`、`patrol-02` 的批准补采均产生 completed recovery；其中两个 recovery 共用同一去重 job，均被启动；
- `keyword-04` 没有产生补采需求且正常终态，按“无需恢复”的 no-op 语义记为 `recoverySucceeded=true`。

recovery 运行现在会携带原始 Agent 请求，避免采集完成后只剩 run ID 而无法重建分析范围。相关 fan-out 和上下文回归由 API 测试覆盖。

## v2 事实层（2026-11-04）

保留既有 30 个业务题和五项指标，新增独立的 `evaluation.factMetrics`。原 `dataSupportRate` 只表示工具覆盖和引用结构完整性，历史的 100% 不能解释为事实准确率。

- `factAccuracy`：核验通过的结构化观测 / 声明的观测。缺失结构化事实的结论计一条不支持的占位声明。只有整条结论的引用、scope、日期、字段、数值和币种均通过时才计入通过数。
- `unsupportedClaimRate`：1 - factAccuracy；没有声明时为 null。
- `citationValidityRate`：有效且范围匹配的引用 / 引用数。同一结论的同一引用列表先去重；evidenceRefs 和 snapshotRefs 各自计数。
- `verificationFailureCount` 和 `issueCounts`：报告失败数量及事实错误分类；过期数据与数值错误分别记录。
- `taskSuccessRate`：预期工具完成、事实验证通过、有观测且报告 complete 的题数 / 总题数。正确拒答和 partial 单独反映在报告状态中，不冒充完成分析。
- `e2eP50Ms / e2eP95Ms`：API run 的 completedAt - createdAt，采用 nearest-rank 分位数；没有真实运行耗时则为 null。离线 checker 耗时不作为 E2E。
- `executionPaths`：真实评测依据模型审计事件标记 llm，`deterministic-*` 单独计数，无证据为 unknown。AI 质量页的分组仅依据保存的 model 标识，不单独证明真实调用成功。

服务端校验与评测共用 shared 的纯函数；API 在创建 Proposal 前执行。新报告使用 schemaVersion 2；老 JSON 仍可读取，但不能凭旧结构通过新门禁。事实正文及摘要从已核验观测生成，推断只作为低置信度 hypothesis 显示。该方法不验证采集源本身的正确性，也不等于因果分析质量评测。

## 离线合成回归

数据集：`synthetic-report-facts-v1`，源码 `apps/agent/src/eval-fact-set.ts`，30 个显式标注案例（10 个可接受，20 个需拒绝）。标注由测试作者编制，尚未经过真实业务盲标复核；不包含账号、真实评论或模型输出。

```powershell
npm run agent:eval -- --fixtures --output output/agent-fact-regression-2026-11-04.json
```

此模式不需要密码，不访问 API，不启用模型，不写业务数据库。baseline 复现旧的“引用数组非空”判断；improved 使用事实校验及降级输出，两个路径使用相同输入集。2026-11-04 实测：

| 指标 | baseline | improved |
|---|---:|---:|
| 接受/拒绝与合成标注一致 | 10/30 | 30/30 |
| 被接受报告中不应接受的比例 | 20/30 | 0/10 |
| 输出中的结构化观测数（含缺失占位） | 31 | 12 |
| unsupportedClaimRate | 19/31（61.29%） | 0/12（0%） |
| citationValidityRate | 36/60（60%） | 22/22（100%） |
| 严格 complete 任务比例 | 10/30 | 9/30 |
| E2E P50/P95 | 未测（null） | 未测（null） |

improved 的事实率分母下降是因为移除了不受支持的声明，不能解释成模型学会回答更多题。任务完成比例没有上升；假设被标为 partial，过期观测只保留低置信度。过期样本再次验证仍报告 stale_evidence，原始门禁失败事件也保留，不能由降级后无错误数字推断首次模型通过。

后续应另建真实报告标注版本，至少 30 份、逐事实核对及盲标复核，并分开统计规则与真实模型。Review 检索现有独立的 72 题合成对照及 Recall@5/10、MRR@10，另有 50 题合成路由混淆矩阵，见 REVIEW_RETRIEVAL_AND_METERING.md；它们不从当前 30 题推导，也不替代获授权真实正文的盲标检索评测。
