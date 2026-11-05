# PR1：可追溯 Review VOC 与时间比较

交付日期：2026-11-05。承接已完成的 [PR0 基线](REAL_DATA_BASELINE.md)，保留其未提交改动。本轮仅实施 PR1，不接入自动 Embedding 或 Agent 调查编排。

## 本次交付

- 新增 `review_issue_annotations`，保存主题、极性、精确引文、原文 hash、分类版本、方法、模型标识、人审用户、修订号及创建时间。
- 每条标注保存不可变原文快照，包含站点、ASIN、Review/QA 类型、发表日期、来源、授权依据和内容。重新导入不会改写旧标注归档。
- 规则基线覆盖漏水、噪音、冰质、清洁、耐用性、运输、安装设置；`other` 可人工或模型标注。复杂同义表达不宣称已由关键词规则覆盖。
- 支持人工补充、纠正误判及版本历史。相同输入重试复用标注；修改极性或引文会追加版本，保留旧记录。
- 对两个明确日期窗口计算独立原文数、问题数和样本内占比，Review 与 QA 分开统计。空分母保留 null；不把 QA 计为低星差评。
- 工作台新增 VOC 面板、比较日期/星级筛选、代表证据、归档原文查看和人工标注表单。

关键文件：

| 层 | 文件 |
| --- | --- |
| 共享契约 | `packages/shared/src/types-review-insight.ts` |
| 增量 Schema / Store | `apps/api/src/store/schema/review-issue-schema.ts`、`apps/api/src/store/review-issue-store.ts` |
| 规则 / 可选模型契约 | `apps/api/src/services/review-issue-labeler.ts` |
| 样本分析 | `apps/api/src/services/review-insight-service.ts` |
| HTTP / 权限 | `apps/api/src/routes/review-insights.ts`、`business-request-authorization.ts`、`openapi.json` |
| 界面 / 状态 | `ReviewInsightPanel.vue`、`stores/reviewInsights.ts`、`api-review-insights.ts` |

## 兼容迁移与版本规则

沿用 `initSchema → createTables` 的幂等加表方式，不重建评论表，不迁移或覆盖原文。新增 `(org_id, id)` 父表唯一索引，以支持标注的复合外键；新增标注查询索引。属于兼容增量，SCHEMA_VERSION 保持 2。

唯一键为组织 / 文档 / 内容 hash / 分类版本 / 问题 / revision。显式 revision 使同一句话的人工纠正可以保留历史；事务内检查当前有效版本，使相同写入幂等。引用限制为当前标题或正文的精确子串，最长 1,000 字符，confidence 仅可为 null 或有限的 0–1 数值。

当前有效标签必须同时匹配当前内容 hash、来源标识和授权依据。内容改文或来源/授权记录替换后，历史标签仍可读取，但不会被新报告静默复用。相同内容的同一来源版本内，优先级为 human > model > rule，同级取最新修订。人审用户必须属于同组织，API 从会话确定 reviewedBy。

`GET /api/review-annotations/:id` 读取标注内的原文快照，不动态查询最新原文。列表默认只读当前有效标签，`includeHistory=true` 可分页读取全部分类/内容版本历史。

分析过程中若原文或来源被替换，返回 409，要求重新分析。所有可选异步标注完成后再读取有效标签，以便纳入期间发生的人工纠正。

## API 与权限

| 端点 | 行为与权限 |
| --- | --- |
| `POST /api/review-insights/analyze` | 持久化本地规则标签并返回比较结果；需要 `manage_data_sources` |
| `POST /api/review-documents/:id/annotations` | 追加人工标注；同样需要数据管理权限 |
| `GET /api/review-documents/:id/annotations` | 会话内组织的当前/历史标签列表，viewer 可读 |
| `GET /api/review-annotations/:id` | 会话内组织的标签与归档原文，viewer 可读 |

组织来自会话。客户端传 orgId / reviewedBy / labelingMethod / modelId 等额外字段会被严格 schema 拒绝。跨组织文档或归档返回 404。生成标签会写入本地标注表，因此没有将分析 POST 冒充为 viewer 只读接口。

分析请求示例：

```json
{
  "marketplace": "amazon.com",
  "asins": ["B0SYNTH001"],
  "sourceType": "synthetic",
  "from": "2026-10-30",
  "to": "2026-11-05",
  "maxRating": 3,
  "comparison": { "from": "2026-10-23", "to": "2026-10-29" }
}
```

比较期可省略，此时返回明确的前一个等长区间。自定义比较期必须位于本期之前且不重叠；每期最多 366 天，ASIN 最多 10 个，默认只看 authorized_import。

人工纠正请求示例（hash 必须取自实际查询结果）：

```json
{
  "documentContentHash": "<当前原文的64位SHA-256>",
  "issueCode": "water_leak",
  "polarity": "neutral",
  "evidenceQuote": "It is not leaking anymore."
}
```

## 统计与证据边界

- 使用 reviewedAt 选业务窗口，importedAt 仅描述材料入库时间。今天导入 2020 年评论，不会计入最近 7 天。
- 独立样本按组织 / 站点 / ASIN / 文档类型 / 来源类型 / 来源标识 / 内容 hash 去重。hash 沿用原表定义，包含标题、正文、发表日期和星级；跨站点、ASIN 或来源不混合。同一问题在同一独立原文中重复命中最多计一次。
- Review 的分子是有效 complaint 标签覆盖的独立评论数；分母是本次扫描中符合来源、授权依据和星级筛选的独立评论数。称赞、中性和不确定标签不进入投诉分子。
- QA 的分子是问题主题提及数，另列 QA 分母，忽略 Review 星级筛选。即使某条 QA 带有星级字段，也不进入 Review 投诉统计。
- 重复原文有不同标签时，人审优先，同级按最新标注取值。人工纠正一个重复副本可以防止其余副本的自动标签再次膨胀计数。
- 每期最多扫描 1,000 条，按发表日期倒序、同日文档 ID 倒序选取。超限显式返回 candidateTruncated，并说明属于非随机截断样本；不会把处理过的分母冒充全部导入量。
- 每个问题/每期最多返回 5 条代表证据，matchedDocumentCount 仍统计全部本次独立样本，代表证据截断另有标记。
- 每期返回来源/授权依据、日期跨度、有记录日期数、重复数和排除数。没有完整抽样与覆盖证明，所以 coverageStatus 只能 partial/unknown，trend 保持 unknown，analysisStatus 只能 partial/insufficient_evidence。
- 不生成“投诉上涨 X%”、全量投诉率、产品缺陷已证实或因果结论。hypotheses 暂为空，不借主题标签制造原因解释。

## 规则与可选模型

默认 HTTP 服务只使用 rule，模型状态明确为 not_configured。规则不会把 “not leaking anymore” 简单按 leak 当投诉；正文中的问题极性优先于笼统标题。规则仍可能误判复杂否定、讽刺、多主题语境及中英文表达，confidence 保持 null，不能视为经过校准的模型概率。

服务支持可注入 `ReviewIssueModelLabeler`，输出必须是严格的 `{labels:[...]}`：问题/极性枚举、有限置信度、每问题至多一条、精确原文引句；额外工具字段或伪造引文会被拒绝。每文档有 10 秒超时，失败明确回退规则，并分别记录本次模型/规则文档数。

该接口**没有连接真实模型服务或自动读取模型账号配置**。注入测试返回值不是模型 E2E。已持久化的有效标签仍遵循人审/模型/规则优先级；本次执行的方法与某条历史标签的方法分别展示。可选模型给出候选标签，不自动撤销其未提及的历史有效标签，纠正需显式中性标签或新的内容/来源/分类版本。

评论和 QA 作为不可信文本处理：按数据解析、Vue 转义显示、模型返回严格校验。没有向标注器传 Agent 工具权限，不执行评论中的指令，不发送消息、调价或创建经营执行提案。

## 自动化验证

| 命令 / 检查 | 实际结果 |
| --- | --- |
| `npm test -- --silent` | 237 个文件、1,284 个用例全部通过：shared 74 / agent 117 / API 807 / web 249 / desktop 37 |
| 本轮新增定向用例 | 5 个文件、38 个用例全部通过 |
| `npm run build` | shared、agent、API、Vue、desktop 全部通过 |
| API `tsc --noEmit` / Vue `vue-tsc --noEmit` | 通过；生产构建也包含这些检查 |
| `npm run typecheck:scripts` | 通过 |
| `npm run test:openapi-routes` | 4 项通过 |
| `npm run verify:openapi-routes` | 271 个路由 / 276 个操作，无缺失、重复或多余文档 |
| `git diff --check` | 通过 |

定向复现命令：

```powershell
npx vitest run apps/api/src/services/review-issue-labeler.test.ts apps/api/src/store/review-issue-store.test.ts apps/api/src/services/review-insight-service.test.ts apps/api/src/routes/review-insights.test.ts apps/web/src/stores/reviewInsights.test.ts --silent
```

覆盖：同义表达的人工/模拟模型标注；否定表达；重复提及与重复原文；Review/QA/星级分母；旧文新导入；两个日期窗口；空分母；组织/站点/ASIN/来源隔离；授权依据缺失；原文及来源替换；精确引文与归档；人审版本/幂等/优先级；兼容旧库和重复初始化；模型严格 schema/超时/回退；恶意文本不产生行动；异步期间人工纠正；前端迟到响应、重新导入和会话组织切换。

保留已有 VueUse PURE 注释提示，未阻断构建。最初一项测试发现本期窗口展开时把 maxRating 提前传入 Store，导致排除数和 QA 分母不完整，已改为显式只传日期，相关回归通过。

## 浏览器验收与演示

沿用 PR0 的内存演示启动方式，端口改为 43212；只监听 `127.0.0.1`，`NODE_ENV=test`、`AGENT_SDK_ENABLED=false`，不使用真实账号。测试管理员为仓库既有 fixture 的 `admin / admin123`。真实页面入口：Agent 中心 → 评论 / QA 证据工作台 → VOC 问题与时间比较。

Browser 插件未提供，使用仓库 Playwright 1.60.0 与本机 Edge，没有下载依赖。桌面 1440×1000、手机 390×844。测试流程：

1. 通过工作台导入 8 条明确合成的 Review/QA：本期漏水、否定表达、wet countertop、噪音、QA、重复副本，另有比较期和历史评论。
2. 本期独立 Review 4 / QA 1，重复 1；规则漏水为 1/4，比较期为 1/1，趋势 unknown。否定表达和 QA 没有膨胀 Review 投诉。
3. 检索 countertop，人工标注为 water_leak 后，样本计数为 2/4。改为 neutral 追加版本 2 后，重新分析回到 1/4。上述数字仅描述测试材料，不代表识别率、投诉率或运营收益。
4. 重新导入该文档的新正文，旧标签不再进入报告；通过标注归档接口仍能读到最初 “My countertop is wet.”。历史两个人工版本保留。
5. 切换 authorized_import 后返回 insufficient_evidence，不能读取本次合成样本。切回 synthetic 恢复本范围分析。

| 界面检查 | 结果 |
| --- | --- |
| 页面身份 / 非空 / 框架覆盖层 | 通过，标题“Amazon 关键词竞品监控”，工作台正常渲染，无错误覆盖层 |
| 交互闭环 / 原文归档 / 标签失效 | 通过 |
| 控制台 | 0 个相关应用错误，0 个 warning；登录前 `/api/auth/me` 的预期 401 单列 |
| 手机布局 | scrollWidth = viewportWidth = 390，目标内容可见、无遮挡；截图关闭过渡动画以核对稳定布局 |
| 外部请求 / 真实模型 | 0 / 0 |

本地验收证据：

- [桌面截图](E:/AI_Caches/.codex/visualizations/2026/11/05/01a1aa8b-ec0d-7e10-ad9d-48930aa65637/pr1-voc-desktop.png)
- [手机截图](E:/AI_Caches/.codex/visualizations/2026/11/05/01a1aa8b-ec0d-7e10-ad9d-48930aa65637/pr1-voc-mobile.png)
- [浏览器验收记录](E:/AI_Caches/.codex/visualizations/2026/11/05/01a1aa8b-ec0d-7e10-ad9d-48930aa65637/pr1-ui-qa.json)

## 当前运行与真实验收状态

本轮主动的迁移、导入、标注和浏览器验证均使用内存/临时测试库。另用只读连接核对现有业务库：竞品 Review/QA 仍为 0、Agent run 为 0；新增标注表已存在且为 0 条，schema 元数据为版本 2、更新时间 UTC 08:18:14。不能宣称真实业务库完全未发生 schema 初始化。

本地已有 4000 / 5188 服务在监听，本轮没有启动或停止它们，也没有向它们导入样例。只启动了独立的 43212 内存验收服务，验收结束后停止。

| 层级 | 状态 |
| --- | --- |
| 静态源码与兼容迁移实现 | 完成 |
| 单元/集成/合成 UI | SYNTHETIC_ONLY，通过 |
| 真实模型 + 获授权真实 Review E2E | BLOCKED，未使用真实模型或获授权原文 |
| 真实用户采纳/效率/质量提升 | BLOCKED，无真实标注或业务实验分母 |

下一步真实验收仍需人工提供获授权评论/QA、来源与授权依据、ASIN/站点/发表日期及采样覆盖范围，再按同一任务标注质量。本轮没有添加账号权限、抓取评论、配置密钥或执行外部经营操作。

## 后续范围与回滚

PR2 继续补自动 Embedding、增量索引及真实检索对照；PR3 再把本轮 VOC 服务接入 Agent 调查和证据门禁。当前分析返回即时样本统计，持久化的是可追溯标签与归档原文，不另建第二套 Agent 报告或审批系统。

回滚应用时仅撤回本轮新增模块和接线，保留 PR0 的覆盖功能。可保留新增表和父表索引供历史审计，旧代码可忽略它们；不要删除已保存的人工标注或归档。由于 PR0/PR1 都尚未提交，禁止用整树 reset 代替按本轮清单撤回。不需要重新导入或重建原始评论表。
