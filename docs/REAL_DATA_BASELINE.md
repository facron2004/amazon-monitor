# PR0 真实数据基线与交付记录

2026-11-05，Asia/Shanghai。初始分支 `amazon-monitor`，HEAD `6fbc1db408fcdb41a2680375abf9c4d2a48491db`，与输入文档基线一致，工作树初始干净。先行审计与文件清单见 [PR0_AUDIT_AND_PLAN.md](PR0_AUDIT_AND_PLAN.md)。本轮仅完成 PR0，没有启动 PR1–PR6。

## 本次交付与兼容性

- 增加 `data-coverage-store.ts`、`data-coverage-service.ts`、共享覆盖类型、只读 API / CLI 和现有 Review 工作台覆盖视图。
- 原始 SERP、Best Sellers、竞品 Review、QA 分别统计；不把派生价格/BSR 历史再次计入。快照中的价格、BSR、评论数字段以非空记录数呈现。
- 按组织、站点、ASIN、类目、来源、日期统计。Review 默认只看 `authorized_import`，合成来源必须显式选择。组织来自会话，客户端不能覆盖；viewer 可读。
- `indexFreshness` 使用最新入库时间，`businessCoverage` 使用快照日期 / `reviewedAt`。Review 工具结果增量增加这两个字段，保留旧 `freshness`；旧调用方和归档仍可读。
- 无 DB schema 迁移，无依赖变更。新增一条 GET 路由；原有导入、检索、引用回跳、等待/恢复和人工审批契约保持兼容。
- 没有抓取、真实模型调用、通知、外部经营写操作、git pull/reset/commit/push，也没有初始化、迁移或 checkpoint 业务数据库。

## 当前业务库观察

数据来自 `E:\Program\Amazon\data\amazon-monitor.sqlite` 的只读事务。覆盖报告检查时间约为 2026-11-05 15:26（UTC 07:26）。环境 Node `v24.14.0`，项目 `1.2.0`。

| 范围 | 关键词 SERP | Best Sellers | Review / QA |
| --- | ---: | ---: | ---: |
| 7 天：2026-10-30—11-05 | 144 条，116 个 ASIN | 200 条，200 个 ASIN | 0 / 0 |
| 30 天：2026-10-07—11-05 | 144 条，116 个 ASIN | 200 条，200 个 ASIN | 0 / 0 |
| 窗口内价格非空记录 | 143 | 200 | 不适用 |
| 窗口内 BSR 非空记录 | 142 | 200 | 不适用 |
| 有观测的业务日期 | 仅 2026-11-05 | 仅 2026-11-05 | 未知 |
| 窗口内额外重复记录 | 0 | 0 | 空分母，比例未知 |

两个窗口内，组织 1 / amazon.com 的采集日志均为关键词成功 3 次、类目成功 2 次，日志记录数分别为 144 / 200，没有失败或重试记录。队列相应 3 / 2 项为 completed。最后一个类目任务结束于 UTC 04:33:15（上海 12:33:15）。这只是已存运行记录，不能证明每个采集字段正确或整个 30 天覆盖完整。

原始全表 SERP 5,493 条，其中 139 条历史数据找不到所属 monitor；安全归属组织的 SERP 为 5,354 条。Best Sellers 15,256 条；派生价格历史 15,076 条；BSR 历史 25,542 条。本轮没有修复或猜测孤立记录归属。按监控目标/站点/日期/ASIN 检查两个原始快照表，没有额外重复行。

竞品 Review/QA、自营 Review、数据源配置、同步记录、Agent run 均为 0。没有可供本轮验收的真实评论授权记录、真实模型运行或业务采纳样本。这不表示外部账号不存在授权，也不表示 Amazon 没有投诉。较早 CURRENT_STATE / DATA_GAPS 中“近期没有采集”的描述是历史观察，当前以本节为准。

## 可复现覆盖查询

从仓库根目录运行；`--db` 必须是已有文件，CLI 只用 `DatabaseSync(..., { readOnly: true })`，不加载 `.env` 或凭据，不调用应用启动/迁移入口：

```powershell
npm run --silent data:coverage -- --db data/amazon-monitor.sqlite --org-id 1 --from 2026-10-30 --to 2026-11-05 --marketplace amazon.com --limit 25
npm run --silent data:coverage -- --db data/amazon-monitor.sqlite --org-id 1 --from 2026-10-07 --to 2026-11-05 --marketplace amazon.com --limit 25
```

本轮 JSON 输出：`output/pr0-coverage-7d.json`、`output/pr0-coverage-30d.json`（本地运行产物，不提交业务数据）。支持 `--asins ASIN1,ASIN2`、`--category-id`、`--source-type synthetic|authorized_import`、`--limit`、`--offset`。

登录会话中的对应接口：

```text
GET /api/data-quality/coverage?from=2026-10-07&to=2026-11-05&marketplace=amazon.com&asins=B000TEST01&reviewSourceType=authorized_import&limit=25&offset=0
```

- from/to 为闭区间，真实日历日期，最长 366 天；ASIN 最多 10 个；分组最多每页 1,000 条。
- `totals` 和 `totalGroups` 覆盖完整过滤范围，不受明细分页影响。本地组织 1 / amazon.com 有 1,998 个历史来源/实体分组，默认明细不会冒充完整结果。
- `recordCount` 是窗口内原始记录数；`totalRecordCount` 是所选实体/来源的全部历史记录数；历史最早/最新业务日期和窗口内日期另列。
- 去重统计在同组织/站点/ASIN/监控目标/来源内计算：快照按业务日期，Review/QA 按内容 hash；不同来源不合并，Review 与 QA 不混算。不计算 Amazon 全量投诉率。
- 快照最新入库时间取 `created_at`；Review/QA 取 `imported_at`。前者不是重新抓取时间的保证，后者不是评论发表时间。
- `daysWithRecords` 只是有记录的日期数；没有完整来源/抽样计划或覆盖证明，因此 completeness / trend 为 unknown。即使每天有评论，也不推断已覆盖全部评论。
- 授权依据只统计是否有记录，不独立审定权利；缺可用原文或依据则 BLOCKED。合成原文可用时为 SYNTHETIC_ONLY；已授权材料可用时仍为 PARTIAL，不能自动升级为真实业务验收。
- 采集/队列汇总按组织、站点及 UTC 运行时间选择，不按 ASIN/类目筛选；队列另显示任务的业务日期。错误仅返回分类，不返回可能含敏感参数的原始错误文本。
- Review/QA 没有类目字段，使用 categoryId 会排除未归属的原文，不能从快照猜测类目。当前覆盖 API 不包含自营销售、广告、利润等其他领域，也没有导入失败历史；对应覆盖仍需原领域接口核实。

## 自动化与离线评测

| 命令 | 实际结果 |
| --- | --- |
| 修改前 `npm test -- --silent` | 230 个文件，1,234 个用例全部通过 |
| 修改前 `npm run build` | shared / agent / API / web / desktop 全部通过 |
| 修改后 `npm test -- --silent` | 232 个文件，1,246 个用例通过：shared 74、agent 117、API 774、web 244、desktop 37 |
| 修改后 `npm run build` | 五工作区全部通过，包含 API 类型检查和 Vue noEmit 检查 |
| 最终界面文案后 `npm --workspace @amazon-monitor/web run build` | Vue 类型检查及生产构建再次通过 |
| 独立 API / Vue noEmit 检查 | 通过 |
| `npm run typecheck:scripts` | 通过，包含新增 CLI |
| `npm run test:openapi-routes` | 4 项通过；新增 GET 后同步原有计数断言 |
| `npm run verify:openapi-routes` | 267 条路由 / 272 个操作，无缺失、重复或多余文档 |
| `npm run review:eval` | 合成 72 题，4 路检索均完成；真实 Embedding / reranker 调用为 0 |
| `npm run agent:eval:routing` | 合成 50 题，50/50 符合编写标签 |
| `npm run agent:eval -- --fixtures --output output/pr0-fact-regression.json` | 合成 30 题，接受/拒绝结果 30/30 符合标签，真实模型调用为 0 |
| 只读现有文件回归 | 8 项覆盖测试通过；查询前后 schema_version 及 SHA-256 一致 |
| `git diff --check` | 通过 |

新的 12 个用例覆盖事件时间/索引时间、空样本、组织/站点/ASIN/来源/类目隔离、QA 分离、授权缺失、内容去重、分页总计、日志错误脱敏、只读文件、HTTP 权限/输入验证和前端迟到响应。继续运行既有 Review 检索、Agent 工具、逐字引文、不可变归档、等待/补数据/人工审批回归。

合成检索结果：keyword Recall@5 0.417 / Recall@10 0.431 / MRR@10 0.399；semantic 为 1 / 1 / 1；hybrid 为 0.991 / 1 / 0.986；测试重排器为 1 / 1 / 1。四路返回引用可读率均为 1。向量刻意编码合成主题，**不是实际模型/用户质量基线**，不据此做性能优化或宣称业务收益。

事实评测的接受/拒绝符合率不等于任务成功率：脚本同时记录一个陈旧证据核验事件，9/30 的 fixture 输出符合其“任务完成”结构口径；没有真实 E2E 耗时或成本分母。不将这些离线数值转写为真实业务指标。

已有 VueUse PURE 注释警告仍存在，未阻断构建。最初只读文件测试用 Buffer 深比较产生测试超时，改用文件 SHA-256 对比后通过；不是放宽产品逻辑或测试超时阈值。

## 合成演示与 UI 验收

为避免触碰业务数据库，可在新 PowerShell 窗口中从仓库根目录启动内存服务：

```powershell
npm run build
$env:NODE_ENV = 'test'
$env:AGENT_SDK_ENABLED = 'false'
@'
import { DatabaseSync } from 'node:sqlite';
import { createStore, initSchema } from './apps/api/src/store.ts';
import { createApiApp } from './apps/api/src/server.ts';
const db = new DatabaseSync(':memory:');
initSchema(db);
createApiApp(createStore(db)).listen(43211, '127.0.0.1');
'@ | node --no-warnings --import tsx --input-type=module
```

只监听 localhost，测试管理员为仓库既有测试 fixture 的 `admin / admin123`，不使用真实账号。结束后 Ctrl+C 并关闭该测试窗口。

1. 打开 `http://127.0.0.1:43211`，登录，进入 Agent 中心 → 评论 / QA 证据工作台 → 数据覆盖与新鲜度。空原文显示 BLOCKED，完整性/趋势未知。
2. 填入合成样例，将三条 `reviewedAt` 改为 `2020-01-01`，导入并查询最近 30 天覆盖。窗口内 0，历史 Review 2 / QA 1，索引新鲜，业务时间仍为 2020 年，重复比例空分母为未知。
3. 把起止日期都设为 `2020-01-01`，查询得到 SYNTHETIC_ONLY 和原始日期；评论与 QA 分开统计，趋势仍 unknown。检索 leaking lid，返回带合成标记的可读原文。
4. Agent 读取、引用回跳与审批路径运行已有集成测试：`npx vitest run apps/api/src/services/review-retrieval.test.ts apps/api/src/routes/review-documents.test.ts --silent`。这些测试将实际工具结果归档、核验逐字引句，重新导入后仍回跳旧版本；缺数据等待、补入后恢复审批、批准后不创建真实合成行动。

浏览器验收：`http://127.0.0.1:43211/`，页面标题“Amazon 关键词竞品监控”，1440×1000 桌面与 390×844 手机视口。Browser 插件未提供，使用仓库 Playwright 1.60.0 和已安装 Edge；默认 Playwright revision 1223 缓存缺失，没有安装或下载依赖。

| 检查 | 结果 |
| --- | --- |
| 页面身份 / 非空 / 错误覆盖层 | 通过，Agent 中心及工作台正常渲染，无框架错误覆盖层 |
| 空数据、旧文新导入、历史日期、授权来源切换 | 全部通过，状态依次为 BLOCKED / BLOCKED / SYNTHETIC_ONLY / BLOCKED |
| 原文检索 | 通过，返回合成标记及可读原文，未启动模型 |
| 控制台 | 0 个相关应用错误、0 个 warning；登录前 `/api/auth/me` 的一次预期 401 单列记录 |
| 网络 / 布局 | 0 个外部请求；手机 scrollWidth = viewportWidth = 390，无横向溢出 |
| 截图 / DOM / 记录 | 已保存，见下列本地验收文件 |

本地证据（不提交到业务仓库）：

- [旧日期评论的桌面覆盖记录](E:/AI_Caches/.codex/visualizations/2026/11/05/01a1aa8b-ec0d-7e10-ad9d-48930aa65637/pr0-coverage-old-review-desktop.png)
- [手机视口截图](E:/AI_Caches/.codex/visualizations/2026/11/05/01a1aa8b-ec0d-7e10-ad9d-48930aa65637/pr0-coverage-mobile-viewport.png)
- [完整浏览器验收 JSON](E:/AI_Caches/.codex/visualizations/2026/11/05/01a1aa8b-ec0d-7e10-ad9d-48930aa65637/pr0-ui-qa.json)

没有运行真实 LLM；“Agent 读取”验证为确定性工具/工作流集成，不冒充模型端到端。Electron 安装包、其他浏览器及真实业务采纳未验收。

## 真实状态与后续人工材料

| 层级 | 状态 |
| --- | --- |
| 静态源码 | 完成 |
| 单元/集成/合成演示 | SYNTHETIC_ONLY；已有采集记录仅做只读基线核实 |
| 真实模型 + 获授权 Review E2E | BLOCKED：没有本轮可用的授权原文与真实模型运行证据 |
| 真实用户采纳/效率 | BLOCKED：没有业务实验或采纳样本 |

下一阶段真实验收需要人工提供：有许可的 Review/QA JSON/CSV 及来源/授权依据；站点、ASIN、发表日期和实际抽样/覆盖范围；已批准使用的模型连接及调用范围（通过现有安全配置入口配置，不写入文档）；真实评测任务和审核人。无需为完成本轮合成验证申请额外账号权限。

## PR1 实际迁移、复用点与测试计划

PR0 验收后再实施：

1. **增量迁移**：在现有 `store/schema/` 增加 annotation 表，在 `schema.ts` 注册；依照 `initSchema` / `ensureColumn` / `runStoreMigrationOnce` 兼容旧库，不重建 `competitor_review_documents`。字段包含 org_id、document_id、document_content_hash、taxonomy_version、issue_code、polarity、evidence_quote、confidence、labeling_method、model_id、reviewed_by、created_at。唯一键按 org/document/hash/taxonomy/issue/quote 去重，索引支持 org/document/hash。原文更新保留历史标注，但新报告只选择匹配当前 hash 的版本。
2. **组织与引用**：annotation 写入通过文档 ID + orgId + 当前 hash 校验；人审用户也必须属于同组织。引用复用既有 canonical ID 与本次 run 原文归档，拒绝非原文片段。旧 hash 标签不能因 ID 未变继续生效。
3. **Store / 服务**：在 `store/types.ts` 增加 Annotation Store 接口并由 `store.ts` 组合；新增规则 labeler 和 ReviewInsight 服务。输入明确 org/marketplace/asins/source/from/to/maxRating，时间比较另传两个明确窗口；返回问题、独立文档分子、合格样本分母、证据 ID/引句、覆盖、数据缺口和假设。无模型配置仍有规则结果，并注明方法。
4. **复用**：现有 JSON/CSV 导入、内容 hash、日期验证、组织过滤、FTS5/混合检索、精确引文 verifier、等待/补数据/恢复、审批和前端工作台。不新建第二套 Review 表、Agent 或审批系统。
5. **统计口径**：只用 reviewedAt 选窗；同文同类问题重复命中只计一次；QA 单列。没有完整来源/时段证明时 trend 继续 unknown，不能把“样本内占比”写成全量投诉率或原因已证实。
6. **测试**：否定表达 not leaking anymore；人工标注同义表达；同文重复命中；旧评论新导入；空分母/不足时序；两个时间窗口；站点/ASIN/组织/来源隔离；重新导入 hash 失效；人审覆盖/历史版本；精确引文和归档回跳；旧库兼容及重复升级。继续跑五工作区测试、类型检查和 OpenAPI 门禁。

PR2 的自动 Embedding、真实人工评测和成本优化均未在本轮启用。

## 回滚

PR0 没有业务库 schema 或数据写入。按本轮文件清单撤回新增覆盖 Store / Service / Route / CLI / UI 接线及可选 envelope 字段，恢复 OpenAPI 路由计数即可；不要重置其他工作。运行产物为被忽略的 JSON/日志与外部截图，不包含密钥。停止临时内存服务即可释放演示数据。
