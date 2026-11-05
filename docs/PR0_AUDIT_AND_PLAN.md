# PR0 只读审计与改动清单

审计日期：2026-11-05（Asia/Shanghai）。在修改业务源码前完成以下只读检查；自动化基线日志另见 REAL_DATA_BASELINE.md。没有 fetch/pull、重置、切分支、运行采集或打开可写业务库。

## 仓库与已有集成点

- 分支：`amazon-monitor`；HEAD：`6fbc1db408fcdb41a2680375abf9c4d2a48491db`。
- 与输入文档基线相同，`git rev-list --left-right --count <baseline>...HEAD` 为 `0 0`；初始 `git status --porcelain=v1` 为空。
- 实际 workspaces：`packages/shared`、`apps/api`、`apps/web`、`apps/agent`、`apps/desktop`。另有 `scripts`、`docs`、被忽略的 `data` / `output` / `release`。
- API：`server.ts` 负责会话/角色检查及路由注册；`store.ts` 组合领域 Store；`store/db.ts` 会初始化及迁移，审计不得调用 `openDatabase` / `openAppStore`。
- 采集：`index.ts` 定时入队，`worker.ts` 执行，`pipeline.ts` / `category-pipeline.ts` 写入快照、价格/排名历史、日志；`queue-store.ts` 负责租约、重试及失败。
- Review：已有 `competitor_review_documents`、来源/授权依据、内容 hash、FTS5、范围过滤、导入及检索服务。`review-retrieval-service.ts` 支持外部向量/RRF，没有自动 Embedding。
- Agent：已有 `search_review_evidence`、`review-workflow.ts` 的等待/恢复/审批、确定性引用校验和 run 归档原文接口。无需建立另一套 Agent 或审批系统。
- 前端：已有 `ReviewEvidenceWorkbench.vue`、`reviewDocuments.ts`、运行详情及质量面板，可增加覆盖信息而不重建界面。

## 业务库只读观察

数据库：`data/amazon-monitor.sqlite`，Node `v24.14.0`。使用 `DatabaseSync(path, { readOnly: true })` 和只读事务，没有执行 schema 初始化、迁移或 checkpoint。

| 项目 | 观察 |
| --- | --- |
| 最近 7 天 | 2026-10-30 至 2026-11-05；3 次关键词、2 次类目成功日志，分别记录 144 / 200 条；没有失败日志 |
| 最近 30 天 | 2026-10-07 至 2026-11-05；与 7 天相同，仅 11 月 5 日有记录 |
| 队列 | 同期 3 个关键词、2 个类目任务 completed |
| 最近快照 | SERP 144 条、116 个独立 ASIN，143 条价格非空、142 条 BSR 非空；Best Sellers 200 条、200 个 ASIN，价格和 BSR 各 200 条 |
| 全量原表 | SERP 5,493；Best Sellers 15,256；价格历史 15,076；BSR 历史 25,542 |
| 原文与授权 | 竞品 Review/QA 0；自营 Review 0；没有可检查的真实评论授权记录 |
| 其他基线 | 数据源配置 0；同步记录 0；Agent run 0；真实模型 E2E 没有验收证据 |
| 去重 | 按监控目标/站点/日期/ASIN 检查，两个快照原表均未发现额外重复行 |
| 组织归属缺口 | SERP 有 139 条历史记录已找不到对应 monitor；不能安全分配给组织，覆盖接口必须排除，不能猜测归属或自动修复 |

本地采集记录证明曾记录成功，不是本轮重新抓取或独立核验 Amazon 内容。30 天仅 1 天有快照，不能据此认定时间覆盖完整。`reviewCount` 是计数，不是评论正文或投诉主题。

## 日期口径审计

逐项搜索 `importedAt/imported_at/reviewedAt/reviewed_at` 并追踪调用：

- `review-document-store.ts` 的 from/to、排序使用 `reviewed_at`。
- `review-evidence-envelope.ts` 的记录业务日期使用 `reviewedAt`；`importedAt` 只用于语料更新新鲜度。
- shared verifier 对引用窗口使用记录业务日期，对 Review 索引新鲜度使用导入观察时间。
- 当前 review workflow 是 retrieval-only，没有 VOC 趋势计算；自营 VOC 使用 `review_date`。未发现将 Review 导入时间用于投诉发生时间统计的计算点。
- 缺口是界面/工具结果未单列 businessCoverage。PR0 将显式展示此边界并增加旧评论新导入回归；不改写既有 freshness 的兼容语义。

## 本轮 PR0 文件与验收清单

1. `packages/shared/src/types-data-coverage.ts`：覆盖查询、聚合及报告类型；增量导出，旧契约可读。
2. `apps/api/src/store/data-coverage-store.ts` 与 Store 接线：参数化只读聚合，统计原始 SERP / Best Sellers / Review / QA；通过 monitor 做快照组织归属；分组分页与全范围总数独立。价格/BSR以原始快照字段非空数呈现，避免将派生历史重复计入。
3. `apps/api/src/services/data-coverage-service.ts`：区分 indexFreshness 与 businessCoverage；样本完整性、真实权限验证与趋势默认 unknown；无原文则 BLOCKED；Review / QA、来源、站点、ASIN 严格分开。
4. `apps/api/src/routes/data-quality.ts`、`server.ts`、`openapi.json`：只读 `GET /api/data-quality/coverage`，组织来自会话，验证日期/范围/分页，viewer 可读。
5. `scripts/report-data-coverage.ts`、npm 脚本及 scripts 类型检查：显式 `--db` / `--org-id` 的只读 JSON 报告，不读取凭据、不迁移或调用外部服务。
6. 现有 Review 工作台/API/Pinia：增加按当前范围查询覆盖、分页、新鲜度/业务时间/来源标记及缺口；避免迟到响应覆盖新范围。
7. 扩展 Review 工具 envelope：增量附带索引新鲜度及业务时间覆盖，明确检索命中只是样本，不构造趋势。
8. 测试：组织/站点/ASIN/日期/来源隔离、QA 分离、旧文新导入、空分母、去重、分页总数、只读旧库、权限及引用归档/降级/审批回归。
9. `docs/REAL_DATA_BASELINE.md`：实际命令/结果、7/30 天基线、合成演示记录、限制、回滚及 PR1 实际迁移/服务/测试计划。

无 DB schema 变更；不提交远端 PR，不启用模型、采集、通知或经营写操作。PR1–PR6 留待 PR0 验收后执行。
