# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> 版本号维护规则（monorepo,统一递增）：
> - 全部 `package.json`（根 / `apps/web` / `apps/api` / `packages/shared`）同步 bump
> - 内部依赖版本（`apps/web`、`apps/api` 里 `@amazon-monitor/shared` 的版本字符串）同步更新
> - `apps/web/src/constants/version.ts` 更新 `VERSION_RELEASE_DATE`
> - 顶部追加新版本小节 + 本次改动条目
> - 类型:`feat:` / `fix:` / `refactor:` / `chore:` / `docs:` / `perf:`

---

## [Unreleased]

### Fixed

- **`.env` 白名单补齐**：`loadEnv()` 此前只放行 87 个键，`.env.example` 里 34 个已文档化的配置（`AGENT_*`、`OPENAI_API_KEY`、`INSIGHT_REPORT_LLM_*`、`REVIEW_EMBEDDING_*`、`AMAZON_SEARCH_*`、`AMAZON_MARKETPLACE_FIDELITY`、`AMAZON_COMPETITOR_VOC_MAX_TARGETS` 与评论采集节奏参数等）写在 `.env` 里会被静默忽略；白名单已与模板对齐（89 个键全部生效），并新增「模板里的键必须全部在名单内」回归用例防止再次漂移。
- **评论采集参数名与默认值对齐**：模板里的 `AMAZON_REVIEW_CONCURRENCY` 代码从未读取（实际读 `AMAZON_REVIEW_COLLECTION_CONCURRENCY`），已改名；`AMAZON_REVIEW_SYNC_TTL_HOURS`（24→12）、`AMAZON_REVIEW_MAX_PAGES`（3→1）、`AMAZON_REVIEW_BREAKER_PAUSE_MS`（10→30 分钟）、`AMAZON_REVIEW_BLOCKED_COOLDOWN_MS`（30→15 分钟）与源码默认值不一致，模板按源码校正。
- **详情缓存兜底值**：`AMAZON_COLLECT_DETAIL_CACHE_ITEMS` 源码兜底 1000、`.env.example` 用 5000，导致无 `.env` 的运行（桌面端、CI）缓存更小；兜底值改为 5000，并新增与模板同步的用例。
- **API 测试套件偶发超时**：`apps/api` 之前没有 vitest 配置，沿用 5 秒默认超时；整套并行跑时（SQLite + supertest + scrypt 口令哈希）个别用例耗时超过 5 秒随机失败，超时用例还会把 `process.env` 留在脏状态，使同文件后续用例以无关的 401 失败。新增 `apps/api/vitest.config.ts`，把 `testTimeout` / `hookTimeout` 提到 15 秒；连跑两轮全量 299 个文件 / 1913 个用例稳定通过。

### Changed

- **文档同步到 1.22.0**：README 全面更新（22 个主视图、9 站点、采集质量与健康、近期版本亮点）并新增英文版 `README.en.md`；`AGENTS.md` / `CLAUDE.md` 的 workspace 列表、测试规模（299 个文件 / 1913 用例）与类目质量口径按实测刷新。

## [1.22.0] - 2026-12-02

### Added

- **竞品价格带筛选支持服务端**：`GET /api/competitors` 新增 `priceMin/priceMax` 参数（作用在 `latest_price`，未观测到价格的竞品被排除），大竞品池可直接在查询层过滤，无需拉全量回前端；客户端筛选按钮保留，两者可叠加使用。路由用例覆盖「下限/区间/无命中」三种情况。


### Added

- **竞品价格带筛选**：竞品池筛选栏新增「最低价 / 最高价」输入（客户端过滤 `latestPrice`，无价格观测的竞品在设置边界时被排除；清空即恢复）；便于快速圈定同价位竞品做对比。纯函数过滤 + 2 个用例（边界内命中/无价格剔除、双空忽略）。

## [1.21.0] - 2026-12-02

### Added

- **详情缓存命中率提示**：命中率 <20% 时，详情缓存行显示警示色（橙色），健康建议新增「检查详情缓存命中」条目并说明排查方向（缓存键/配送范围/共享是否生效）；命中率恢复正常后提示自动消失。


### Changed

- **运维手册补齐新配置**：`docs/operations-guide.md` 新增「运行阈值与保留期配置」小节，汇总广告挤压阈值、品牌集中度阈值、自动保留期清理三个新旋钮，并说明各自在采集中心哪里验证效果（行动中心事件、partial 率、缓存命中、类目质量与健康建议）。

## [1.20.0] - 2026-12-02

### Added

- **品牌价格带可视化**：类目简报的品牌抽屉新增「价格带」指标（如 `$109.99（$89.99–$129.99）`），来源为品牌矩阵的平均/最低/最高价并按站点货币格式化；无价格观测时不显示该指标。配 2 个用例（格式化与空值）。


### Added

- **品牌价格带（数据扩展）**：品牌矩阵新增 `avgPrice/minPrice/maxPrice`（当日该品牌上榜商品的价格带），类目日报的品牌矩阵行在有价格时追加「avg $X」；品牌竞争从"占了多少坑位"延伸到"卖在什么价位"，便于定位价格带空档。共享 `buildBrandMatrixSnapshots` 计算并加用例。

## [1.19.0] - 2026-12-02

### Added

- **详情缓存命中率按来源拆分**：`detail-cache` 返回 `bySource.keyword/category` 两组计数，面板悬停显示「关键词：命中 X / 加载 Y（Z%）；类目：命中 X / 加载 Y（Z%）」——两条链路的缓存收益可分别评估，健康评分仍使用合并命中率。


### Added

- **详情缓存命中统计覆盖类目链路**：类目榜单复用缓存计入命中、新读详情页计入加载，命中率指标（`detail-cache` 接口 / 面板 / 健康评分）现在同时反映关键词与类目两条链路；新增用例断言"缓存命中时不打开新页面且 hits+1"。


### Added

- **类目详情缓存跨任务共享（性能）**：类目榜单的详情缓存同样提升为进程级共享（沿用日期/站点键，并新增可选 `detailCacheVariant` 维度供未来区分配送范围），同日重跑类目任务可复用详情读取；写入走 `rememberBestSellerDetail` 按条目上限淘汰，避免共享 Map 无界增长。新增用例覆盖缓存键 variant 隔离与共享缓存写入。

## [1.18.0] - 2026-12-02

### Added

- **详情缓存命中率进入健康评分**：命中率 <20% 扣 5 分（有读取记录时），评分明细写出「详情缓存命中率 5%（-5）」；命中率异常低通常意味着缓存键/共享范围失效，或详情页参数频繁变化，值得排查。


### Added

- **详情缓存命中率指标**：新增 `GET /api/collectors/detail-cache`（OpenAPI 已登记，路由基线 287/292）——进程级详情缓存与加载次数；采集中心「详情页重试记忆」面板底部显示「详情缓存：命中 X 次 / 加载 Y 次（Z%）」，可直接验证上一轮缓存共享是否生效并量化节省的页面加载。


### Added

- **关键词详情缓存跨任务复用（性能）**：详情页计算出的 BSR/价格/徽章等数据此前缓存在采集器实例内，实例随任务创建而销毁，同一天重跑或不同关键词命中同一 ASIN 都要重新打开详情页；现在缓存提升为进程级共享（仍按日期 + 站点 + 配送范围分键、沿用条目上限淘汰），同日相关任务可复用详情读取结果，减少最贵的页面加载。新增单测锁定「两个采集器实例共享同一缓存」。

## [1.17.0] - 2026-12-02

### Added

- **保留期自动清理（Worker）**：Worker 启动后立即执行一次、此后每 `AMAZON_RETENTION_INTERVAL_HOURS`（默认 24h，0 关闭）清理超期执行日志（`AMAZON_RETENTION_LOG_DAYS`，默认 180 天）与诊断截图（`AMAZON_RETENTION_SCREENSHOT_DAYS`，默认 30 天）；定时器 unref 不影响进程退出，失败只记录告警不中断采集。此前清理依赖手动按钮，长期运行仍会积累；现在无需人工干预。sweeper 单测覆盖立即执行/周期执行/停止/关闭/异常容错。


### Added

- **采集截图保留期清理**：新增 `POST /api/collectors/screenshots/prune?days=14`（`manage_collection` 权限、OpenAPI 已登记）——删除 `data/collector-screenshots` 下超过保留期的诊断截图，返回删除数量与释放字节；执行明细头部新增「清理截图（14 天）」按钮，提示释放空间大小。采集失败截图只对短期排查有价值，长期堆积会占满磁盘；helper 用临时目录单测覆盖「只删旧文件/目录不存在/窗口下限」三种情况。


### Added

- **执行明细保留期清理**：新增 `POST /api/collectors/task-logs/prune?days=90`（`manage_collection` 权限、OpenAPI 已登记）——删除保留窗口外的任务日志，返回删除条数；采集中心「执行明细」头部新增「清理 90 天前」按钮（无写权限时隐藏），清理后自动刷新。长期运行下日志表会持续膨胀、拖慢队列/健康查询，按保留期清理是维持采集吞吐的基础维护能力。

## [1.16.0] - 2026-12-02

### Added

- **健康评分可执行建议**：评分卡片在非满分时直接显示下一步动作（如「先查失败原因」「调整关键词时间预算」「检查类目采集缺口」），悬停给出具体操作说明；建议按扣分权重排序（失败率 > 类目质量 > partial > 冷却 > 补采 > 复用 > 耗时），由纯函数 `collectorHealthAdvice` 生成（+3 用例：优先级、逐项映射、满分返回 null）。


### Added

- **关键词 partial 高频词**：`keyword-coverage` 响应新增 `topKeywords`（窗口内 partial 次数最多的 5 个关键词）；健康面板覆盖卡片悬停显示「高频 partial：ice maker ×3 · blender ×1」，把 partial 率从"多少比例"下钻到"哪些词在拖后腿"。

## [1.15.0] - 2026-12-02

### Added

- **关键词 partial 率纳入健康评分**：partial 率 ≥25% 扣 10 分、≥50% 扣 20 分，评分悬停明细写出「关键词 partial 率 60%（-20）」；与类目质量、补采率、冷却页等并列，让"关键词采集经常提前收工"直接影响健康分。


### Added

- **关键词采集覆盖**：新增 `GET /api/collectors/keyword-coverage?days=7`（组织隔离、OpenAPI 已登记）——统计关键词任务总数与「Partial collection」次数/占比（任务日志里 pipeline 已记录的分页未采完标记）；采集中心健康面板新增「关键词采集覆盖」卡片，显示完整/总数与 partial 占比，有 partial 时警示色。关键词采集是否因时间预算/翻页中断而缩水，一眼可见。


### Added

- **类目缺口持续性提示**：采集缺口区块把逐行数据合并为「按类目的连续天数」——同一类目连续多天 partial/empty 时显示「连续 N 天」标签，标题汇总「N 个类目连续缺口」；一次性 partial 与持续性缺口被区分开（纯函数 `qualityGapStreaks`，+2 用例：连续/间隔计数、同日去重与空输入）。

## [1.14.0] - 2026-12-02

### Added

- **类目采集缺口明细**：新增 `GET /api/collectors/bsr-quality-issues?days=7&limit=20`（组织隔离、OpenAPI 已登记）——返回 partial/empty 的具体行：日期、类目、实际/期望数量与缺口原因（如 `Missing ranks: 91-100`）；采集中心新增「近 7 天类目采集缺口」区块，最多展示 5 条，点击悬停看完整 issue，质量卡片从"有多少缺口"下钻到"缺在哪"。


### Added

- **类目采集质量纳入健康评分**：健康评分新增扣分项——近 7 天类目采集 ok 率 <80% 扣 10 分、<50% 扣 20 分；数据来自上一轮的质量汇总接口，评分悬停明细会列出「类目采集质量 ok 率 40%（-20）」这样的具体原因。


### Added

- **类目采集质量可视化**：新增 `GET /api/collectors/bsr-quality-summary?days=7`（组织隔离、OpenAPI 已登记）——按窗口统计榜单快照质量的 `ok/partial/empty` 数量（按类目监测项聚合）；采集中心健康面板新增「类目采集质量」卡片，有 partial/empty 时显示警示色，悬停/文案直接给出三类计数。store 侧补 `getBsrQualitySummary`（单条 GROUP BY 查询）与质量列表的日期区间过滤（`startDate/endDate`）。

## [1.13.0] - 2026-12-02

### Added
- **Review 计数改为 SQL COUNT（性能）**：Review 采集同步状态里的「已存评论数」不再分页拉取（原实现按 1000 一页循环累计，评论多的商品会多次查询），改为 store 的 `countProductReviews` 单条 `COUNT(*)`；新增 store 用例覆盖空计数、按商品隔离计数。
- **品牌集中度阈值可配置**：新增 `AMAZON_BRAND_CONCENTRATION_THRESHOLD_POINTS`（默认 10pt，1–50 可调），达到 **2 倍阈值**记为 high——不同类目品牌格局差异大，运营可按需收紧或放宽信号灵敏度；`.env.example` 已补充说明，config 用例覆盖默认值与覆盖值，shared 用例验证自定义阈值下的静默/触发行为。
- **品牌集中度上升进入行动中心**：新增事件类型 `BRAND_CONCENTRATION_SURGE`（「品牌集中度上升」）——类目信号 `brand_concentration_surge` 现在会生成行动中心事件（无 ASIN，按类目/关键词归属），证据携带两日 CR3 与涨幅，建议复核头部品牌动作并评估差异化策略。生成器新增页面级信号路径（此前无 ASIN 的信号会被直接跳过），配 1 个单元用例断言事件类型、作用域与证据文本。

- **品牌集中度上升信号**：类目信号新增 `brand_concentration_surge` —— Top20 CR3 较前一日上升 ≥10pt 时生成信号（≥20pt 为 high），内容含两日 CR3 与涨幅，显示在类目信号列表与日报信号段；页面级信号不带 ASIN（asin/brand 为空），不参与单品归因。共享 `analyzeCategorySignals` 计算（+2 用例：跃升触发与持平静默），Web 侧补中文标签「品牌集中度上升」。

## [1.12.0] - 2026-12-02

### Added
- **覆盖缺口明细**：类目日报在 partial 采集时追加「覆盖缺口：Missing ranks: 7, 8」（复用共享 `describeRankCoverageGaps`），ok 时不显示；采集不完整时读者能直接看到缺了哪些排名，而不是只看到一个百分比。shared 用例覆盖 ok/partial 两条分支。
- **类目日报数据质量行**：类目日报「项目概览」新增「数据质量：ok（覆盖 96/100，96%）」——把榜单采集的覆盖数与 ok/partial 分级直接写进报告，避免日报在采集不完整时被误读为市场变化；覆盖数据来自本次快照数与 `crawlTopN`，质量分级沿用 pipeline 既有判定。
- **品牌集中度日环比**：类目日报的品牌集中度行增加「较昨日 ±pt」（如「Top20：CR3 45%（8 个品牌），较昨日 +8pt」），由当日与前一日榜单快照分别计算 CR3 后求差；没有前一日数据时不显示变化，避免首日噪音。

- **类目日报「品牌集中度」小节**：按 Top20 / Top50 / Top100 计算 CR3（前三大品牌占位比例）与品牌数量，例如「Top20：CR3 45%（8 个品牌）」；无快照时显示「无榜单快照」。高 CR3 = 少数品牌垄断货架，低 CR3 = 格局分散、新品仍有机会。数值由共享 `computeBrandConcentration` 纯函数计算（+2 用例），类目 pipeline 传入榜单快照的 brand/rank。

## [1.11.0] - 2026-12-02

### Added

- **类目日报「促销密度」小节**：类目日报新增第七节——覆盖商品数、带优惠券/限时 Deal/带徽章商品的数量与占比（来自本次榜单快照的 `couponText`/`dealBadge`/`cardBadge`），无快照时显示「无榜单快照」。与关键词侧「竞争强度」互补：关键词看广告位，类目看促销与徽章密度；共享 `CategoryReportPromoDensity` 入参与渲染函数，shared 用例断言 30%/20% 占比文案。
- **广告挤压阈值可配置**：新增 `AMAZON_ADS_PRESSURE_THRESHOLD_POINTS`（默认 15pt，1–50 可调），关键词采集把它传给事件判定——不同品类/站点对「广告位变多」的敏感度不同，运营可按需收紧或放宽；`.env.example` 已补充说明，config 用例覆盖默认值与覆盖值。
- **广告位挤压升级（P1）**：广告占比不仅相对前 7 天上升 ≥15pt，且**最近 3 天连续上升**时，事件的紧急等级提升为 P1，并在证据里追加「广告占比连续 3 天上升：25% → 50% → 75%」；判定逻辑并入共享 `adsPressureEvidence`（新增 `recentShares` 入参与 `escalating` 输出，+2 用例），pipeline 计算最近 3 天占比并断言事件等级。
- **广告位挤压事件（ADS_PRESSURE_RISING）**：关键词采集时若当日广告位占比比前 7 天加权占比高出 ≥15pt，就在行动中心生成一条关键词级事件（无 ASIN）——标题「广告位挤压」、证据含当日占比与前 7 天对比、建议复核出价与 listing 转化；同日重跑按既有事件 upsert 不重复。共享侧新增 `adsPressureEvidence` 纯函数（+3 用例），pipeline 用例覆盖首次触发与重跑去重。顺带修正：日报/事件的当日竞争数据改为取本次内存快照（此前首次采集时读到的是空结果，日报会误显示「无 SERP 快照」）。
- **广告占比趋势**：关键词详情面板在市场容量旁追加「广告占比 45% → 50%（+5pt）」——对比窗口内首个与最新有快照日的广告位占比（`competitionTrendLabel`，+2 用例）；占比不变或无足够快照时不显示，避免噪音。配合紧邻的「广告 8/16（50%）· 徽章 3 · 券 2」可同时看到当前值与变化方向。

## [1.10.0] - 2026-12-02

### Added

- **日报加入竞争强度**：关键词日报新增「竞争强度」小节——当日广告位占比（含与前 7 天对比的百分点）、带徽章/带优惠券商品数；数据来自 SERP 快照聚合（`listKeywordCompetition`），无快照时显示「无 SERP 快照」。报告小节统一由共享 `buildDailyReportMarkdown` 渲染（原有「采集异常」顺延为第七节），用例断言广告占比、`+10pt` 变化与徽章计数。
- **关键词竞争强度（广告/徽章/优惠券）**：市场容量接口新增 `competition`（逐日卡片数、广告位数、徽章数、优惠券数，来自 SERP 快照的 `is_sponsored`/`card_badge`/`coupon_text`）；关键词详情面板在市场容量旁显示「广告 8/16（50%）· 徽章 3 · 券 2」，悬停说明含义。把已采集字段聚合成可直接读的竞争信号（`listKeywordCompetition` 存储聚合 + 纯函数 `keywordCompetitionSummary`，含存储聚合与 UI 用例）。
- **补采构成与复用率纳入健康评分**：Review 补采统计新增 helpful 维度（按站点统计 `helpfulJobCount/helpfulReviewCount`），健康面板的 Review 卡片显示「补采构成：差评 N 次 · 有用 M 次」；采集健康评分新增「浏览器复用率 <50% 扣 5 分」项（数据来自浏览器池指标），复用率骤降（浏览器崩溃/反复重启）会直接反映在评分上。纯函数 `reviewPassMixSummary`（+2 用例）与健康评分复用率用例（+2）覆盖。

## [1.9.0] - 2026-12-02

### Added

- **有用评论补采可视化**：任务日志新增 `helpful_page_count` / `helpful_review_count`（schema 双写 + 两处 `ensureColumn` 迁移），Review 执行的耗时提示追加「有用评论补采 N 页 / M 条」，与「差评补采」并列显示，便于判断某个商品是差评偏少（需要 critical 页）还是评论总量太少（需要 helpful 页）。pipeline 用例断言两类补采计数同时落库。
- **Review「有用」评论补采**：最近评论条数少于阈值（`AMAZON_REVIEW_TOP_PASS_THRESHOLD`，默认 8）时，额外请求一页 `sortBy=helpful`（`AMAZON_REVIEW_TOP_PASS_PAGES`，默认 1，0 关闭）——新品/低评论量商品的评论列表往往不足一页，补上买家置顶的「最有帮助」评论后 VOC 样本更接近真实口碑；与差评补采互不冲突（差评不足→补 critical，评论太少→补 helpful），共用限速器与去重，补采失败只放弃补充页、封锁仍按原逻辑终止。
- **浏览器复用指标**：浏览器池新增启动/复用/峰值并发/空闲关闭计数，`GET /api/collectors/browser-pool` 返回进程生命周期统计；采集中心「详情页重试记忆」面板底部显示「浏览器池：启动 X · 复用 Y · 峰值并发 Z · 空闲关闭 W」，可直接验证热浏览器复用是否生效（配合上一轮 Review 采集复用）。池计数逻辑配 1 个单测（连续两次 acquire 复用同一浏览器、峰值并发、空闲关闭）。
- **Review 采集复用热浏览器（性能）**：Review/竞品评论采集不再每个目标 `launch → close` 一次 Chromium，而是和关键词/类目采集共用同一个热浏览器池（每个目标仍使用独立 context 做语言/站点隔离，context 先关闭再归还浏览器）。每次评论目标省掉约 1s 启动开销，采集中心一天多个目标时收益叠加。生命周期抽成 `withReviewBrowser` 辅助函数并配 5 个单测（正常归还、采集异常、建 context 失败、中途 abort、开始前已 abort），确保 context 不泄漏、lease 只归还一次。
- **采集健康评分**：健康面板新增「采集健康评分」卡片（0–100，绿/黄/红三档），由可观测问题扣分得出：失败率（>10% 起扣，最多 -40）、冷却中的详情页（每个 -3，最多 -15）、差评补采触发率（≥60% -10）、详情页耗时占比预警（-10）；悬停列出每一笔扣分原因。所有输入都来自已有面板数据（`collectorHealthScore`，+3 用例）。详情页冷却列表并入采集中心统一刷新，避免面板各自请求。
- **失败面板时间窗口与失败率**：健康面板失败区块新增 `7 天 / 30 天` 切换（复用 `failure-summary?days=` 接口），切换后重新拉取分布与趋势；同时显示「失败率 5/6（83%）」并按任务类型在悬停里给出明细（`collectFailureRateLabel`，+2 用例）。绝对失败数会被任务量变化干扰，失败率更适合判断采集健康度。

## [1.8.0] - 2026-12-02

### Added

- **失败趋势**：`GET /api/collectors/failure-summary` 响应新增 `daily`（逐日任务数/失败数，随 `days` 窗口）；健康面板失败区块头部显示「失败趋势 0 · 3 · 1」，悬停给出逐日明细与峰值日期。纯函数 `collectFailureTrendLabel` 负责渲染与峰值定位（+2 用例），空数据不渲染。

- **失败错误归一化聚合**：共享包新增 `normalizeCollectErrorForGrouping`——把错误文本里的 URL、ASIN、时间戳、日期、引号取值、数字替换为占位符后再聚合（只取首行、截断 300 字）。失败面板的高频错误不再是"每条 ASIN 一条"，而是真正的同类失败计数；采集器报错文案里 `for ASIN B0ABC12345` 与 `for ASIN B0XYZ98765` 会合并为 `for ASIN <asin>`。3 个共享用例覆盖 URL/ASIN、时间戳/日期/带引号值、首行与截断。

- **失败分布面板**：新增 `GET /api/collectors/failure-summary?days=7`（组织隔离，OpenAPI 已登记）——按任务类型汇总「失败/总数」，并按错误文本聚合出现次数最多的 8 条错误；采集中心健康面板新增「近 7 天采集失败」区块，逐类型显示失败比例与最常见错误（悬停看全文），没有失败时整块不渲染。失败统计与新鲜度、补采率并排，便于快速判断是站点封锁、解析异常还是数据质量不足。

- **采集健康面板加入 Review 补采**：健康面板新增第 5 张卡片「Review 差评补采」，显示近 30 天 `触发补采任务数/总任务数`、触发率与补回差评条数（触发率 ≥60% 标红，提示最新评论严重偏正面）；数据随采集中心刷新一次性加载（不再由执行明细面板重复请求），健康卡片网格改为自适应列宽以容纳 5 张卡（`auto-fit minmax(190px, 1fr)`），视觉审计 0/0/0。汇总逻辑抽成纯函数 `reviewCriticalPassTotals`（+2 用例）。

- **差评补采质量统计**：新增 `GET /api/collectors/review-critical-stats?days=30`（组织隔离，OpenAPI 已登记），按站点聚合 Review 采集任务日志——任务数、触发差评补采的任务数、补回差评样本数；采集中心「执行明细」头部新增一行摘要「Review 采集 N 次 · 差评补采 M 次（X%）」，悬停显示补回条数。运营可以直接看出哪些站点/时段差评需要额外翻页才能拿到（评论可见性差异），也可以据此判断补采阈值的合理性。

- **差评补采可视化**：`amazon_collect_task_log` 新增 `critical_page_count` / `critical_review_count` 两列（存量库 `ensureColumn` 自动补），Review 采集任务日志记录补采页数与差评条数；执行明细的耗时单元格悬停提示追加「差评补采 N 页 / M 条」，无需新增列即可看到补采是否发生、补回多少样本。

- **Review 差评补采**：最近评论页里差评（1–2 星）少于阈值（`AMAZON_REVIEW_CRITICAL_NEGATIVE_THRESHOLD`，默认 3）时，额外请求一页 `filterByStar=critical` 的差评列表（`AMAZON_REVIEW_CRITICAL_PAGES`，默认 1，0 关闭），把"最新评论恰好都偏正面"导致的口碑样本偏差补回来。补采页与主列表共用同一个进程级限速器 / 封锁熔断 / 市场校验；补采失败（非封锁）只放弃补充页、不影响主采集，封锁仍按原逻辑终止任务。跨页重复的评论在入库前按 review id 或「星级+日期+标题+正文」去重，避免虚增样本数；URL 构造与判定函数均有单测覆盖。

## [1.7.0] - 2026-12-02


### Added

- **日报竞品口碑统一到两条链路（含我方对比）**：把上一轮的日报小节抽成共享模块 `buildDailyReportVocSection`，**关键词日报**同样追加「竞品口碑（近期评论）」小节（近 14 天、最多 500 条样本、TOP30 ASIN）；并在其后追加「我方对比」小节，用 `compareReviewThemes` 输出「竞品问题更集中：漏水 ×2（我方 0）」/「我方问题更集中：噪音 ×2（竞品 0）」两类结论（差异不足 2 条时明确写"暂无可执行结论"）。没有任何竞品评论样本时整段不出现。

- **类目日报加入竞品口碑**：类目采集在生成日报后，会用共享词表归纳「当前榜内 TOP30 ASIN 对应的竞品评论」（近 14 天、最多 500 条样本），并在日报末尾追加「竞品口碑（近期评论）」小节——覆盖 ASIN 数/样本数 + 提及最多的 5 个问题主题（含差评条数）；没有竞品评论样本时整段跳过，不产生空段落。新增共享 `whereIn` 过滤与 `listCompetitorReviewSamples({ asins })` 支持，便于按类目 ASIN 批量取数。

- **冷却恢复统计**：详情页在冷却后首次成功读取时不再直接删除记忆，而是清零失败计数并累加 `recovered_count` / `last_recovered_at`（新增列 + 存量库 ensureColumn）；采集中心冷却面板新增「近期恢复（7 天）」列表，显示 ASIN、站点、恢复次数与最近恢复时间（`recentlyRecoveredStates` 纯函数 + 用例）。这样能区分"页面只是临时限流"与"页面确实坏掉"。

- **手动解除详情冷却**：新增 `DELETE /api/collectors/detail-retries/:asin?marketplace=`（幂等，要求 `manage_collection` 权限并纳入请求授权矩阵与 OpenAPI），采集中心冷却面板每行新增「解除」按钮（无写权限时隐藏），成功后即时从列表移除并提示——误判或页面已恢复时可以手动解除，不必等冷却到期。

- **详情页冷却可视化**：新增 `GET /api/collectors/detail-retries`（组织隔离、`coolingDownOnly`、`limit`，OpenAPI 已登记），采集中心新增「详情页重试记忆」面板——列出冷却中的 ASIN、站点、连续失败次数、剩余冷却时间（"3 小时后重试"/"25 分钟后重试"/"可重试"）与最近错误；冷却到期后自动从列表消失。运营可以直接看到"这一轮有哪些详情页被跳过、为什么"。

- **详情页失败冷却（性能）**：新增 `amazon_detail_retry_state` 表与 `AMAZON_DETAIL_RETRY_FAILURES`（默认 2）/`AMAZON_DETAIL_RETRY_COOLDOWN_HOURS`（默认 24h）——同一 ASIN 的详情页连续失败达到阈值后，在冷却期内直接跳过该 ASIN 的详情页，成功一次即清除记忆，`forceRefresh` 可绕过。关键词与类目（含榜单详情）两条链路都生效；采集器通过 `DetailRetryHooks` 与 store 解耦，记录失败绝不影响主采集流程。此前每个任务都会对已损坏/被限制的详情页重复付一次页面加载成本。

- **竞品评论主题归纳**：竞品抽屉的「买家评论」区新增高频问题标签（漏水 / 噪音 / 制冷结冰 / 故障耐用性 / 出冰质量 / 尺寸容量 / 清洁卫生 / 到货包装 / 客服售后），按「提及数 → 差评数」排序取前 3，标签悬停显示「N 条提及，其中差评 M 条」，**点击标签即可筛选评论列表**（再次点击或切换竞品自动清除筛选）。词表是中英双语、可解释的关键词规则（不做黑盒分类），一条评论可命中多个主题；词表已下沉到 `packages/shared`（`buildReviewThemes` 等，前后端共用，shared 新增 6 个用例）。

- **对照差额提示**：共享包新增 `compareReviewThemes`（只报「赢的一方至少 2 条提及」的差异，按差幅排序取前 3），竞品抽屉在两条主题行下方显示一行结论：竞品问题更集中时给出「漏水 ×5（我方 1）」，我方更集中时以蓝色显示「我方差评更集中：…」；双方差异不足 2 条时不提示，避免单条评论冒充风险。

- **我方 vs 竞品问题对照**：`GET /api/competitors/:asin/reviews` 的响应新增 `themes`（该竞品评论主题）、`ownThemes` 与 `ownReviewCount`（我方近 90 天自有商品评论用同一词表归纳）；竞品抽屉在竞品标签下方显示「我方近 90 天（N 条）」及问题标签，无样本时提示先采集/导入 Review VOC，让「他们的问题」和「我们的问题」可以直接对照。

## [1.6.0] - 2026-12-01

### Added

- **详情页重复读取与 ZIP 重试收敛（性能）**：`recoverMissingCriticalMetrics` 此前在「配送 ZIP 已校验」的情况下，仍会对同一份未变化的详情文档再读一次（额外一次 settle + 迟到指标轮询，无评分商品约 +3s）。现在文档未变化直接复用第一次读取结果；只有真正重新应用 ZIP（页面被导航走）时才重开页面重读。同时 ZIP 恢复改为「每 context 最多 2 次尝试」：并发商品共享同一次在途尝试，避免限流环境下每个无评分商品都重跑整条 ZIP 流程（实测该流程可耗到 25s 上限）。
- **采集诊断扩展与导航等待实验**：`npm run diagnose:collection` 现在同时输出数据完整度（有价格/有 BSR/有 BSR 类目、缺失评分/评论数）并支持 `--detail-wait commit|load` 实验开关。实测 3 页关键词 job：**list 4.3s / detail 55.6s**（48 个详情，总采集 66s）；2 页 commit 模式反而更慢（38 个详情 59.2s，且数据完整度无提升），因此默认保持 `domcontentloaded`，`AMAZON_COLLECT_DETAIL_WAIT_UNTIL` 仅作诊断用途。
- **竞品评论接入 Worker 队列**：新增任务类型 `competitor_voc`（`targetId` = 竞品池 id）。采集中心「运行范围」新增「仅竞品评论」，任务表支持按该类型筛选；Worker 按竞品 ASIN 逐个执行，**职位跳过语义**——目标在新鲜度 TTL 内或冷却中时以零计数成功结束（不重试、不消耗评论页访问）。`all` 批量**故意不包含**竞品评论：评论页是最敏感的反爬面，只在显式请求时排入队列（可用 `AMAZON_COMPETITOR_VOC_MAX_TARGETS` 控制批量上限）。未知竞品 id 在入队前就被 404 拒绝。
- **竞品买家评论界面**：新增 `GET /api/competitors/:asin/reviews`（按组织隔离、ASIN 校验、limit/offset、30s 私有缓存），竞品抽屉新增「买家评论」区——显示已采集条数与差评条数、星级与日期、评论标题与正文摘要，并支持「只看差评」筛选；评论按日期倒序，最多展示 8 条，未采集时提示运行 `npm run collect:competitor-voc`。评论加载走 `useCompetitorReviewSamples` composable（竞态保护、失败不清屏成假数据）。
- **竞品 Review 采集（新能力）**：新增 `competitor-voc` 采集链路——`npm run collect:competitor-voc [limit]` 会按「核心/上升/活动/观察」分层顺序取追踪中的竞品 ASIN，抓取其 product-reviews 页最近评论，写入新表 `amazon_competitor_review_sample`（按 ASIN+日期幂等替换），并用 `amazon_competitor_review_sync` 记录新鲜度与封锁冷却。复用自有商品 Review 的整套风控：进程级节奏控制、每 ASIN 新鲜度 TTL、封锁后逐 ASIN 冷却与熔断（两个链路共享同一个熔断器，评论页被封锁时自有/竞品采集会一起暂停），默认只覆盖 Top 5 竞品（`AMAZON_COMPETITOR_VOC_MAX_TARGETS`）。这一步补上了「竞品买家在抱怨什么」的数据来源，后续可在界面做竞品 VOC 聚类。`ReviewCollectTarget.productId` 因此改为可选（竞品目标没有自有商品行）。
- **商品与类目日报也按站点金额**：自有商品列表（销售额、广告花费）与 KPI 条（合计销售额）、类目日报抽屉的商品现价改用 `formatMoneyForMarketplace`（`OwnedProduct`/快照本身都带 marketplace）。至此除广告花费（单市场模块）与类目日报文本里的差价（工具函数未接站点）外，界面价格都按站点/币种展示。
- **更多界面接入按站点金额**：价格时间线（明细与差价的「+/-」）、品牌打法卡（价格带）、竞品活动日历（价格区间与每日最低价）、类目看板表格、类目差异面板（前后价与差价）都改用按站点的金额格式；并修正 CAD/AUD 的显示歧义——`en-CA`/`en-AU` 只输出 `$`，现在用 `en-US` 的组合显示为 `CA$`/`A$`，加拿大价格不会再被误读成美元。仍保留 `$` 的位置：自有商品列表/KPI（数据里没有 marketplace）、广告花费（广告模块单市场）、类目日报文本（工具函数未接站点）。
- **金额按站点/币种展示**：`marketplace-money` 的站点档案从 4 个（US/UK/DE/JP）扩展到全部 9 个支持站点（新增 CA→CAD/en-CA、AU→AUD/en-AU、FR→fr-FR、IT→it-IT、ES→es-ES），并新增 `formatMoneyForMarketplace(value, marketplace)`（未知站点回退 US 档案，空值统一显示 `-`）。竞品池价格、竞品抽屉的最新价/最低价、关键词详情商品价格、类目商品抽屉价格改用该函数——此前这些位置一律显示 `$`，加拿大站价格被显示成美元、欧洲站没有 €；`amazon.com.au` 的前缀也不会再被误判成 `amazon.com`。
- **详情耗时占比告警**：采集中心在执行明细标题旁，当最近连续 3 天详情页耗时占比 >80% 时显示提示「连续 3 天详情页耗时占比 >80%（最近 9x%），建议优先优化详情采集」；不足 3 天、占比不高或高低交错时不提示（未测到耗时的天不算 0，直接跳过）。配合上一轮的耗时趋势，形成「指标 → 趋势 → 异常提示」的闭环。
- **采集耗时趋势**：新增 `GET /api/collectors/duration-trend?days=7`，按天聚合任务日志里的 `list_ms / detail_ms`（无指标的旧记录不计入），采集中心「执行明细」标题旁显示「近 N 天 · X 次任务 · 平均列表 1.3 秒 / 详情 22.0 秒」，悬停可看逐日明细。调优（详情缓存、ZIP 冷却、浏览器复用）的效果从此可以直接在界面上对比，而不用翻日志。
- **采集相位指标落库（性能可观测）**：采集器新增 `onPhaseStats` 回调，把每个任务的 `listMs / detailMs / cardCount / detailCount` 报到 pipeline，写入 `amazon_collect_task_log` 并通过 `/api/collectors/logs` 返回（关键字与类目任务都覆盖，含解析器缓存命中后的实际详情读取数）。采集中心「耗时」列悬停即可看到「列表 1.3 秒 · 详情 23.0 秒 · 16 张卡片 · 16 个详情页」，性能从此有历史数据可查，而不是只有一行 console 日志。
- **竞品池排序**：竞品池工具栏新增排序下拉——默认顺序 / **新上架优先** / **Listing 资产优先** / 类目排名优先 / 评论数优先 / 价格从低到高。排序在搜索与来源/分层过滤之后执行，且是稳定排序（同分保持原顺序）；未知值（没采到上架时间、无类目排名、无评论数、无价格）一律排在最后，不会因为"未知"被当成最优或最差。这样 21–25 轮新采的资产与上架时间字段可以直接用来回答"最近谁在冲"、"谁在认真做详情页"。
- **新品标记（竞品池）**：竞品池表格在产品行新增「新品」chip（上架 ≤90 天时显示，tooltip 给出上架日期），产品 tooltip 追加「上架 YYYY-MM-DD（N 天）」；竞品抽屉的上架时间也显示为「日期（N 天）」。纯前端派生（`utils/listing-age.ts`，5 个用例覆盖整日差、未知/非法/未来日期、90 天边界与标签格式），未知上架时间不会显示为新品。
- **采集浏览器进程复用（性能）**：关键词与类目采集此前每个任务都 `launch → 用 → close` 一次 Chromium。新增 `browser-lease.ts` 浏览器池：任务之间保持一个热进程（空闲 `AMAZON_BROWSER_IDLE_MS` 后自动关闭，可用 `AMAZON_BROWSER_REUSE=false` 关闭），并发安全（只有所有租约都释放后才开始空闲计时）、崩溃自愈（`isConnected()` 失效即重新启动）、配置代理池时自动禁用（避免沿用旧出口）。Worker 与 API 关闭时会显式回收热进程。实测本机每任务冷启动 156ms + 关闭 382ms ≈ 538ms，复用后摊薄为 ≈0（仅首次启动），**每任务省约 0.5s**；44 个任务的日跑约省 22s，手动「采集全部」32 个关键词约省 16s。
- **新品冲击识别（上架时间参与信号）**：类目新进入信号（`new_top_20/50/100` 与 `new_product_breakout`）现在会读取详情页的上架时间——上架 **≤90 天**即把告警级别提升为 high，并在信号内容（进而进入行动中心事件证据）里写明「Listing is only N days old (first available …)」。一个新上架就冲到 Top50 的产品，比老品同样的排名变化更值得立刻跟进；没有采到上架时间时不改级别，不做猜测。
- **详情页「上架时间」采集**：详情解析新增 `dateFirstAvailable`，从详情要点 / 商品信息表里读取多语言标签（`Date First Available`、`Im Angebot von amazon.de seit`、`Date de première disponibilité`、`Data di prima disponibilità`、`Fecha de primera disponibilidad`、`発売日`），并归一化为 `YYYY-MM-DD`（支持 `June 21, 2024` / `21. Juni 2024` / `2024年6月21日` / `21/06/2024` 等格式，找不到则保留为空而不是猜）。字段贯通详情缓存（解析器版本升到 v11）、关键词/类目快照与竞品池（`date_first_available` 列，竞品池 COALESCE 不覆盖历史观测），类目商品抽屉与竞品抽屉展示「上架时间」。这是判断「新品 vs 老品」最直接的一条证据。
- **Listing 资产在更多界面可见**：抽出 `ListingAssetChips` 组件与 `listingAssetChips/presentListingAssetChips` 工具（`on`/`off` 三态、紧凑模式只显示已具备的资产），在类目商品详情抽屉（原有）、**竞品抽屉**（新增「Listing 资产」区，未知时显示"未发现"）与**关键词详情商品行**（紧凑 chip，仅当该行确实采过详情页时展示）三处统一呈现，避免把"没读详情"误显示成"没有资产"。
- **Listing 资产升级信号与行动事件**：类目信号新增 `listing_asset_gained`（A+/视频/品牌故事任一从"没有"变为"有"，且两日都真正读过详情页才比较），并贯通到行动中心事件 `LISTING_ASSET_UPGRADE`（含 Listing 资产标题、建议动作与邮件简报标签/分桶），关键词链路同样生成该事件；自动复盘对这类事件按「当前详情页仍有任一资产 → CONTINUING，全都没有 → REVERTED」判定。这样 21 轮采集到的资产字段被真正用起来，而不是躺在表里。
- **详情页 Listing 资产采集（A+ / 视频 / 品牌故事）**：详情解析新增三个布尔字段——`hasAplusContent`、`hasVideo`、`hasBrandStory`，用于判断竞品是否在做详情页投入（A+ 模块、产品视频、品牌故事模块；品牌故事往往只有品牌备案卖家才有）。三个字段贯通详情缓存（解析器版本升至 v10）、关键词/类目快照表与竞品池（新增 `has_aplus_content` / `has_video` / `has_brand_story` 列，`ensureColumn` + 建表 SQL 双写，竞品池按 COALESCE 语义不覆盖历史观测），并在类目商品详情抽屉新增「Listing 资产」chip 区（有详情采集时间才展示，避免把"未读"误显示为"没有"）。
- **配送 ZIP 失败冷却（性能）**：某站点+邮编持续设置失败时（本机实测即如此：位置编辑器不打开 / 超时），此前**每个关键词任务**都会重新付一次 ZIP 设置成本（13s 起步，最坏 25s 上限），32 个关键词的日跑等于白烧 7–13 分钟。现在失败后该 marketplace+邮编进入冷却（默认 5 分钟，`AMAZON_ZIP_COOLDOWN_MS` 可调、0 关闭）：冷却期内后续任务跳过 ZIP 尝试、只打一行跳过日志；换站点/邮编或冷却过期会重新尝试，成功即清除冷却。冷却期的数据仍按「ZIP 未校验」作用域进入详情缓存，不会被当成已校验位置复用。
- **按站点解析配送邮编**：此前所有站点共用 `AMAZON_ZIP_CODE`（默认 97201 美国邮编），在 amazon.ca / .co.uk / .de 等站点上配送位置编辑器根本不会接受这个格式，ZIP 设置必然失败、价格只能取 Amazon 自己猜的位置。现在每个支持站点都有内建邮编与城市（CA `M5V 2T6`/Toronto、UK `SW1A 1AA`/London、DE `10115`/Berlin、FR `75001`/Paris、IT `00144`/Roma、ES `28001`/Madrid、JP `100-0001`/Tokyo、AU `2000`/Sydney），可用 `AMAZON_ZIP_CODE_CA/_UK/_DE/_FR/_IT/_ES/_JP/_AU` 单独覆盖；`AMAZON_ZIP_CODE` 只保留给 amazon.com。位置校验也改为「邮编（容忍空格差异）或城市名」，不再硬编码 97201/Portland。
- **多市场采集支持扩展**：支持站点从 4 个（US / UK / DE / JP）扩展到 9 个，新增 `amazon.ca`、`amazon.com.au`、`amazon.fr`、`amazon.it`、`amazon.es`。配套改动：浏览器时区按站点解析（Toronto / Sydney / Paris / Rome / Madrid）、新站点写入对应货币偏好 cookie（CAD / AUD / EUR，美国站仍强制 USD）、解析器识别前缀美元（`C$`/`CDN$`→CAD、`A$`/`AU$`→AUD、`S$`→SGD、`HK$`→HKD、`MX$`→MXN、`R$`→BRL），竞品手加入池的站点下拉与关键词站点输入提示同步更新。此前这些站点的 URL 会被 SSRF 白名单直接拒绝，价格也会被误记为 `$`。
- **市场容量时间序列（趋势）**：新增 `GET /api/keywords/:id/market-size?days=30`，把逐页结果头聚合成「每天一个点」（优先取 page 1 的总数，统计当天已采页数），返回首末变化率。关键词详情面板在「约 20,000 条结果 · 16 条/页」旁显示「近 N 天 +11.1%（18,000 → 20,000）」与 64×18 迷你折线（`role="img"` + 可访问名称，窄屏隐藏）。市场容量由此从单日快照变成可读趋势，能判断关键词对应的市场在变大还是收缩。
- **无评分商品不再空等迟滞指标（性能）**：详情解析在评分/评论数缺失时，原先会先等评论区块可见（2s）、再用 `waitForFunction` 轮询（1.2s）、最后整页再解析一次。对完全没有评价区块的新品/长尾商品，这三步纯属空等（约 3.2s/个，且每个都要多跑一次整页解析）。现在读取前先用 `locator.count()` 检查文档里是否存在任何评论 DOM：没有就直接返回首屏结果，不再等待与轮询；有评论 DOM 的商品行为完全不变。单元测试锁定「无评论区块时 `waitForFunction` 不被调用」。
- **跨任务详情缓存复用（性能）**：搜索采集器此前在「配送 ZIP 未能校验」时直接丢弃跨任务共享的详情缓存（`hasVerifiedDeliveryZip` 三元判断），于是同一 Worker 里相邻关键词任务对重叠 ASIN 的详情页全部重抓。现在缓存始终共享，但缓存键新增 `verified | unverified` 交付位置作用域：未校验 ZIP 的读取只与同样未校验的任务复用，绝不会和"ZIP 已生效"的读取混用（价格/BSR 不会跨市场串数据）。实测同一进程连续采集 `ice maker` 与 `nugget ice maker`（各 16 条，共享 8 个 ASIN）：第二个关键词详情读取 **16 → 8 次**、详情阶段 **23.0s → 6.3s**。诊断脚本同步支持 `--keywords "a,b"` 复现该测量。
- **关键词详情展示市场容量（SERP 结果总数）**：`GET /api/keywords/:id/detail|history` 的响应新增 `serpSummaries`（当日各页结果头），关键词详情面板头部显示「约 20,000 条结果 · 16 条/页 · 已采 3 页」，tooltip 保留 Amazon 原文（`1-16 of over 20,000 results`）。上一轮入库的市场容量数据由此真正可见，也把「覆盖 Top N 需要几页」摆在页面上。
- **SERP 结果总数入库（市场容量证据）**：新增 `amazon_keyword_serp_summary` 表，按「关键词 + 日期 + 页码」记录结果头解析出的 `result_start / result_end / result_total / results_per_page / result_text`（唯一约束 + 重跑同日覆盖），关键词 pipeline 在写快照的同一事务内落库。这是系统第一次能追踪「某关键词的市场在变大还是变小」，也能解释覆盖率：16 条/页时覆盖 Top 100 约需 `crawlPages=7`。`extractSearchCardsWithScroll` 相应返回 `{ products, meta }`，采集中心日志与 `.env.example` / 运维手册同步说明该换算。
- **采集耗时实测与自适应滚动**：新增 `npm run diagnose:collection`（[benchmark-collection-timing.ts](scripts/benchmark-collection-timing.ts)），对真实 Amazon 跑一次「仅采集、不写库」的关键词采集并输出相位耗时。实测（1 页 / 16 条结果 / 详情并发 5）：**list 2.4s、detail 15.2s**（≈4.7s/个详情页），3 页关键词 job 估算约 50s，远低于 10 分钟 worker 预算 —— 因此暂不需要详情页数量上限。同时实测发现 **US 版式一页就是 16 条结果，滚动不新增卡片**；现在采集器会解析结果头 `1-16 of over 10,000 results`，得到每页条数后**首屏已满一页就不再执行滚动补采**（每页省约 1.5s 无效滚动），日志里也会明确写出「16/16 cards, 1-16 of over 10,000 results」。滚动补采本身保留：对确实懒加载的版式（实测新加坡版式一次渲染 48 条）仍然生效。
- **关键词链路也生成推荐位 / 评分结构 / 月购事件**：`generateKeywordSnapshotDiffEvents` 此前只处理评分下降与 Listing 变化；现在同样对比 SERP 快照上的详情字段（徽章、五星占比、月购下限），产出 `BADGE_CHANGED` / `RATING_STRUCTURE_SHIFT` / `PURCHASE_SURGE` 三类事件，证据带 before/after。守住两条边界：只有前后两天都真正读过详情页才比较（漏采不会伪造"推荐位消失"或"月购崩塌"）；同一 ASIN/日期若类目链路已经生成同类事件，关键词链路不再重复写入，同日重跑保持幂等。
- **推荐位 / 评分结构 / 销量热度进入行动中心**：新增 `InsightEventType`：`BADGE_CHANGED`、`RATING_STRUCTURE_SHIFT`、`PURCHASE_SURGE`，由对应类目信号生成，事件证据带上 before/after（徽章、五星占比、月购下限）并进入行动中心、报告与简报（新增「🏅 推荐位变化 / ⭐ 评分结构变化 / 🔥 销量热度跃升」事件标签）。同时补上自动复盘：按当前快照匹配「事件后状态」记 CONTINUING、回到「事件前状态」记 REVERTED，徽章复盘要求当天确实读过详情页。此前这三类信号只出现在简报与日历里，无法在行动中心跟进。
- **评分结构与销量热度信号**：类目信号新增 `rating_share_up` / `rating_share_down`（五星占比变动 ≥8 个百分点，Top20 且下降记 high）与 `purchases_surge`（月购下限同时满足「翻倍」且「至少 +1000」，过滤掉单个档位跳动的噪声）。两类信号同样只在前后两天都真正读过详情页时生成（`detail_collected_at` 守卫），进入类目情报、Excel 证据行与简报：新增「🔥 销量热度跃升」「⭐ 评分结构变化」标签，简报「其他变化」新增「销量热度」bucket，评分变动归入既有「评分变化」bucket。
- **竞品池接入评分分布**：`amazon_competitor_pool` 新增 `rating_distribution_json`（关键词与类目两条入池语句都写入，冲突更新用 `COALESCE`），竞品抽屉新增「评分分布」区块，直接显示竞品的 5★~1★ 结构。此前竞品池只有平均分，看不出评分是自然分布还是 5★/1★ 双峰。
- **品牌矩阵接入推荐位 / 月购 / 五星占比**：`BrandMatrixSnapshot` 新增 `badgeCount`（品牌当前带徽章的 ASIN 数）、`boughtInPastMonthTotal`（品牌各商品「x+ bought in past month」下限之和，作为销量热度代理）、`fiveStarShareAvg`（已读到评分分布的商品的五星占比均值），由 `buildBrandMatrixSnapshots` 从详情页字段聚合，写入 `amazon_brand_matrix_snapshot` 新增列；类目日报简报抽屉的品牌面板新增「推荐位 ASIN / 月购热度 / 五星占比」三项指标。此前品牌矩阵只能看排名与促销，看不到推荐位覆盖和评分结构。
- **采集器相位耗时日志（性能观测）**：关键词与类目采集结束时各输出一行汇总——页数、卡片数、详情读取数，以及 list（导航 + 懒加载滚动）与 detail（详情页批量）两段耗时。此前只有 pipeline 层的总耗时，无法判断时间是花在搜索页还是详情页，调参只能靠猜。
- **详情页评分分布（5★~1★ 占比）采集**：`product-detail-parser` 新增 `ratingDistribution`，从 `#histogramTable` 逐行解析星光等级与百分比（等级取 aria-label「5 stars represent 70% of rating」或行首数字，百分比取行内 `NN%`）；只读到 2 个等级及以下视为「未读到」而不是「全 0」，避免把残缺 DOM 存成"0 星产品"。随详情页回填到关键词快照与 Best Sellers 快照新增的 `rating_distribution_json` 列（详情缓存版本升到 v9），类目详情抽屉新增「评分分布」条形图。这是唯一能把「4.5 星来自 90% 五星」与「4.5 星来自 5★/1★ 双峰」区分开的公开信号，此前系统只有平均分。
- **详情页采集卖家 / 配送方与库存状态**：`product-detail-parser` 新增 `sellerText`（优先 `#merchant-info` 整句，其次新版 `#tabular-buybox` 的「Ships from / Sold by」行，最后回退 `#sellerProfileTriggerId` / `#bylineInfo`）与 `availabilityText`（`#availability` / `#outOfStock`，保留"In Stock"/"Only 3 left in stock"原文）。两者随详情页一起回填到关键词快照与 Best Sellers 快照（`seller_text` / `availability_text` 两列，详情缓存 key 升到 v8），并同步进竞品池（冲突更新用 `COALESCE`，没观察到不清空）：类目详情抽屉新增「库存」指标与「卖家 / 配送」区块，竞品抽屉新增「卖家 / 库存」区块，关键词商品行 tooltip 带出卖家与库存。此前系统只有价格/排名，看不到"谁在卖、还有没有货"。
- **徽章变化信号（推荐位进/出）**：类目信号新增 `badge_gained` / `badge_lost`，`analyzeCategorySignals` 对比前后两天的详情页徽章并产出信号（进入 Top20 的提升为 high，其余 medium；丢失为 low）。信号进入类目情报、Excel 行、行动中心日历标签与简报：「推荐位变化」新增独立 bucket，`signalTag` 为「🏅 推荐位变化」，`signalAction` 提示核对 Listing 与 Review。类目看板表格在商品行加「推荐」标记（tooltip 带出徽章名与近月购）。
- **BSR 行的详情采集证据 `detail_collected_at`**：Best Sellers 列表卡不显示徽章，徽章只能来自详情页；此前"今天没采详情"与"今天没有徽章"在数据上无法区分，直接做徽章对比会把每次详情漏采变成假的"推荐位消失"。现在类目快照新增 `detail_collected_at`（详情缓存版本随之升级，当前 v8），徽章变化只在前后两天都真正读过详情页时才生成信号。
- **竞品池带上徽章与月购量**：`amazon_competitor_pool` 新增 `card_badge` / `bought_in_past_month` 两列，关键词与类目两条入池语句都会写入（冲突更新用 `COALESCE`，即"这次没看到"不会把已知值清空；coupon/deal 仍保持"页面没有就是结束"的语义）。竞品抽屉新增「徽章 / 近月购」指标，竞品表格在没有促销 chip 时用「推荐」标记，tooltip 里带出完整徽章与近月购。竞品池此前只有价格/排名/评论数，看不到推荐位与销量强度。
- **详情页熔断基准脚本**：新增 `npm run benchmark:detail-breaker`（[benchmark-detail-breaker.ts](scripts/benchmark-detail-breaker.ts)），用本地 fixture HTTP 服务模拟 Amazon 限流（超过 N 个请求后不再响应），对比开关熔断的耗时与请求数，不触碰真实 Amazon。实测 48 个详情页、并发 5、1s 导航超时、第 5 个请求后开始hang：关闭熔断 13.4s / 48 请求，开启熔断 3.3s / 14 请求；生产 `AMAZON_COLLECT_DETAIL_TIMEOUT_MS=15000` 时差距按比例放大。
- **详情页回填徽章与月购量（类目 BSR 也入库）**：`product-detail-parser` 新增 `cardBadge`（`#acBadge_feature_div` / `#zeitgeistBadge_feature_div` 等 badge 容器）与 `boughtInPastMonth`（`#socialProofingAsinFaceout_feature_div`，缺失时回退整页文本）解析。详情页本来就是关键词链路为 BSR 排名、类目链路为 TopN 商品访问的页面，现在同一趟访问顺带回填这两个信号：关键词快照带上详情页解析值，`amazon_bestseller_rank_snapshot` 新增 `card_badge` / `bought_in_past_month` 两列（详情缓存 key 升到 v6），类目详情抽屉展示徽章与「近月购」。Best Sellers 列表卡本身几乎不显示这两项，只有详情页能拿到。
- **搜索页懒加载补采（每页从 16 条到整页 48 条）**：Amazon 搜索结果页只把第一批卡片写进首屏 HTML，其余在前端接近列表末尾时追加。采集器此前在首卡出现后只 `evaluate` 一次，懒加载版式（如新加坡站一次渲染 48 条、部分帐号会分批追加）下会漏掉后续卡片 —— 生产库 `amazon_keyword_serp_snapshot` 里 11-21/11-24/11-26 三天都是 3 页 × 16 行（后续实测确认 US 版式一页本身就是 16 条，见下方「采集耗时实测与自适应滚动」）。新增 `extractSearchCardsWithScroll`：按 `AMAZON_SEARCH_EXPECTED_CARDS`（默认 48）为上限滚动补采，每轮滚动后重新解析并在卡片数不再增长时（`AMAZON_SEARCH_STABLE_PASSES`，默认 2）提前结束；每轮都过风控守卫、受软截止时间约束（`SCROLL_PASS_BUDGET_MS`），可用 `AMAZON_SEARCH_SCROLL_PASSES=0` 回到只读首屏。首屏已是整页时一次滚动都不做。
- **搜索结果竞争信号入库**：搜索卡新增两列采集字段 —— `card_badge`（Amazon's Choice / Overall Pick / Best Seller / New Release，只认 badge 元素里的文案，标题里出现 "Best Seller" 不算）与 `bought_in_past_month`（Amazon「1K+ bought in past month」社交证明，按 K/M 归一化成数值，支持 en/de/fr/es/it/ja 六种文案）。两者随快照写入 `amazon_keyword_serp_snapshot`，关键词详情面板展示徽章与「近月购 1K+」。此前这两类公开信号完全没有入库。
- **ASIN 价格走势时间跨度**：类目详情抽屉与运营行动中心抽屉的价格走势卡新增「近 7 天 / 近 30 天 / 近 90 天 / 全部」切换。卡片此前只拿到单日（或 30 条截断）的价格历史，图上永远只有 1 个采集点；现在按 ASIN 一次拉取完整历史（`limit=1000`，无日期过滤）后在本地按区间过滤，切换区间不再发请求。KPI、折线/柱状图与下方明细随区间联动，区间内无采集点时给出空状态提示，区间起点以最新采集日为准。
- **采集任务软截止时间（partial commit）**：新增 `amazon/deadline.ts`。worker 在硬超时之前先给采集器一个软截止时间（默认留 12% 预算、最少 15s、最多 120s 给写库阶段，可用 `AMAZON_COLLECT_SAVE_RESERVE_MS` 覆盖），采集器到达该时间后不再发起新的列表页 / 详情页请求，直接把已有页面交回 pipeline。此前 10 分钟一到 AbortController 直接把整个任务打掉，**已采集的全部数据一起丢弃**；现在会先落库（关键词记 partial 说明，类目走既有的 ok/partial 分级）。
- **市场错配守卫（不再把境外市场价格写进 US 监控）**：新增 `amazon/marketplace-fidelity.ts`。Amazon 会按出口地理位置跳转站点（实测本机 `amazon.com` 被 302 到 `amazon.sg`，价格是 S$），采集器此前照单全收：11-30 的关键词快照里 80 行全是新加坡市场商品、`currency` 却记为 `$`。现在每次列表页导航后比较「实际服务的站点」与监控配置的市场，`strict`（默认）直接抛出可操作的错误（提示配置 `AMAZON_COLLECT_PROXIES` 或改用 `AMAZON_MARKETPLACE_FIDELITY=warn`），`warn` 只记一次日志继续，`off` 关闭守卫。

### Fixed

- **review 采集同样做市场错配守卫**：评论页也会被 Amazon 地理跳转，此前会把境外站同 ASIN 的评论记到自营商品名下。现在评论页导航后同样过 `assertMarketplaceFidelity`，命中即按不可重试失败上抛（不触发评论冷却之外的额外重试）。
- **详情页采集被限流时不再空烧整个时间预算**：新增 `amazon/detail-failure-breaker.ts`。详情页是采集任务里最贵的一半（关键词单页补采后最多 144 个详情页、类目 Top50 也是 50 个），此前每个详情页都独立超时 + 重试，Amazon 一旦开始限流，整份预算会被逐页超时吃光，任务最终只剩列表页数据、还把自己越刷越像爬虫。现在按 job 共享一个「连续失败」计数器（`AMAZON_COLLECT_DETAIL_FAILURE_LIMIT`，默认 5，0 关闭）：连续 N 个详情页失败就停止本次 job 的详情补采，保留已经解析好的列表行（关键词保留 SERP 行，类目保留 BSR 行），并只打一行日志说明；中间只要成功一次就清零，偶发下架商品不会误伤。
- **采集被 Amazon「勾选框」风控页卡满超时（采集超时 10 分钟的主因）**：Amazon 现在会返回一种新的机器人校验页（`Check the box to continue.` / `I am human`），页面结构与普通 Amazon 页面一样、只是没有商品卡。原有风控识别只覆盖经典 CAPTCHA 文案，因此这类页面被当成「页面加载慢」，每轮都要等满 `AMAZON_COLLECT_TIMEOUT_MS`（当前 .env 为 90s），再叠加 3 次重试、以及重试走 `loadSearchViaHomePage` 的多达 4 次导航，单个任务 5 分钟起步、最终撞上 10 分钟 worker 超时。现在 `page-guards` 增加了该校验页的文案 / 标题 / DOM 识别（含多语言），并新增 `waitForContentOrChallenge` 在等待列表卡的同时轮询风控标记 —— 命中即抛出不可重试的 block 错误，几百毫秒失败并交给队列退避重试。
- **采集详情页重复导航**：`recoverMissingCriticalMetrics` 此前对每个缺评分/评论数的商品都会重新导航到同一个商品 URL（即使该 context 的配送 ZIP 早已校验过）；现在只有真正重新应用了 ZIP 时才重新加载。店铺品牌页查询按浏览器 context 缓存（同一个类目页里大量商品来自同一店铺），不再每个商品都跳一次店铺页。
- **设置配送 ZIP 被遮罩挡住白等 30 秒**：`zipInput.click()` 没有传 timeout，走 Playwright 默认的 30s，而 Amazon 的 `#redir-modal`（语言/跳转弹窗）会拦截指针事件，点击一直重试到超时。现在改为先关闭遮罩、再用 `fill`（直接聚焦，不走指针）写入并给每次交互加 4s 上限（`AMAZON_ZIP_INTERACTION_TIMEOUT_MS`），整个 ZIP 流程再加 25s 总上限（`AMAZON_ZIP_SETUP_TIMEOUT_MS`）。失败日志改为单行并带上 Amazon 实际返回的配送地（此前刷屏几十行 Playwright 调用栈）。
- **行动中心整表扫描（页面加载慢的主因之一）**：「当天事件 OR 当天复盘过的」这条条件用 `substr(updated_at,1,10) = ?`，无法走索引，SQLite 直接放弃那个 OR 变成全表扫描 —— 实测 17k 行下首页 581ms、配套 `COUNT(*)` 260ms，而日期单条件只要 8ms。改成 `updated_at` 半开区间 + 新增索引 `(updated_at, review_result)` 后走 MULTI-INDEX OR：首页 7ms、COUNT 0.1ms（已核对两种写法的结果集完全一致）。
- **总览首屏请求瀑布**：`overview` 视图加载把 `keywords.setKeywords(await dashboard.loadOverview())` 写成 `Promise.all` 数组的第一个元素，导致另外三个请求要等它整个 RTT 结束才发出，首屏白白多一轮往返。
- **超大静态资源**：空状态插图 `operations-empty-state.png` 是 966KB 的 1586×992 图，实际只显示 72×46px；站点图标 `project-icon.png` 是 1.6MB 的 1254×1254 图。改为 1.2KB WebP（保留 PNG 回退）与 128×128 PNG 图标，首屏少下约 2.5MB。
- **后台轮询不判可见性**：顶栏 worker 状态每 5s 轮询、且不判断 `document.visibilityState`，窗口最小化后仍持续压到 API 的单条同步 SQLite 连接上。

- **依赖安全升级**：`npm audit --omit=dev --audit-level=high` 由 6 个漏洞（含 1 个 critical：cross-spawn 的 Windows 批处理命令注入）降为 **0 漏洞**——升级 body-parser / cross-spawn / fast-uri / hono / @hono/node-server / zod 到修复版本，`package-lock.json` 同步更新；`audit:production` 闸门恢复通过。
- **发布闸门的偶发超时**：浏览器测试中的详情页 worker 用例（默认 5s）与 ZIP 校验用例（20s）在并行/高负载下会超时，现分别提升到 20s / 30s；浏览器套件单独与整链运行均稳定通过（32 用例）。
- **OpenAPI 契约基线**：新增路由后覆盖率脚本的路由数基线（273→276、OpenAPI 278→281）同步更新，避免发布闸门误报。

## [1.5.0] - 2026-11-30

### Added

- **侧栏账号区块**：登录用户显示名 + 角色标签 + 退出登录入口（`sessionStore.logout()` 此前无任何 UI 调用，共享工作站无法切换账号）。
- **采集器并发重构**：详情页采集改为 per-lane worker 模型（`runLimitedConcurrency` 传递 lane 标识，新增 `detail-page-workers`），同一 lane 固定浏览器上下文，降低风控触发；补齐 store 层测试（category-price / category-snapshot / competitor / keyword-snapshot / review-guards）。

- **侧栏账号区块**：登录用户显示名 + 角色标签 + 退出登录入口（`sessionStore.logout()` 此前无任何 UI 调用，共享工作站无法切换账号）。

### Fixed

- **采集错误文案净化**：总览新鲜度徽章 / 采集中心失败横幅 / 评论 VOC 状态卡 / 采集任务与日志表的 Playwright 原始错误（含 ANSI 转义符、调用栈、本地截图路径）改为清晰的首因摘要。
- **采集任务队列表分页与搜索**：任务队列增加 50 条/页分页（此前全量渲染历史队列）；搜索"任务 ID、目标或错误"现在真正匹配目标名称（关键词文本 / 类目名 / SKU），修复了此前只能匹配数字 ID 导致搜不到任何任务的问题。
- **权限拒绝提示本地化**：403 响应改为中文角色指引（"当前账号为只读角色……请切换到运营或管理员账号"），不再透出英文 "Forbidden: role cannot modify this business domain"。
- **AI 任务描述标签本地化**：Agent 生成任务的描述字段（原因 / 风险 / 置信度 / 依据）由英文标签改为中文。
- **初始包体积回归**：确认弹窗的 ElMessageBox 改为懒加载（此前把 Element Plus 及其依赖拖进每个登录用户的初始包），初始 JS 389KB → 278KB、初始 CSS 163KB → 119KB，`verify:web-bundle` 重新通过。
- **全站无障碍 100**：修复所有视图的 WCAG 对比度（小字 tertiary/quaternary → secondary、绿色 / 青色 / 蓝色文字 token 加深）、进度条可访问名称（25 处）、筛选控件 aria-label（40+ 处）、标题层级、表格溢出与行高密度；全部视图 Lighthouse Accessibility 与 Best Practices 达 100。
- **查询性能**：`insight_events` 增加复合索引 `(status, review_due_date)`（复盘到期队列 71ms → 1.1ms）、品牌矩阵增加日期前置索引（全表扫描 → 索引查找）。
- **采集失败截图保留策略**：`data/collector-screenshots/` 增加 14 天保留期修剪（挂 runtime-pruner），修复磁盘随失败采集无限膨胀。
- **复盘自动评估结论中文化**：`review-evaluator` 写入 `userNote` 的自动复盘结论与各分支原因（评分回升 / Listing 回退 / 品牌矩阵持续等约 30 条）由英文翻译为中文。
- **类目差异表密度回归**：黑五等促销密集期每行可达 5 个变化类型标签，全量渲染把行撑到 71px（预算 52px）且标签溢出单元格——标签最多展示 3 个（余量折叠为 +N，悬停显示完整清单）、商品格对齐全站 28px 缩略图、去除冗余品牌行与 small 外边距后行高回到 46px。

### Changed

- **服务文案全面中文化**：竞品 / 列表健康 / 评论 VOC / 利润 / 库存 / 广告 / 每日运营 / 报告撰写等 13 个后端服务的用户可见建议 / 原因 / 风险 / 影响文案（约 250 条）与通知邮件简报（约 85 条）由英文翻译为简体中文。
- **通知简报中文版**：竞争情报简报（文本 + HTML 渲染）的章节标题、指标标签、执行摘要改为中文。
- **文档测试计数刷新**：CLAUDE.md / AGENTS.md 的测试规模更新为实测值（266 文件 / 1625 用例）。

## [1.4.0] - 2026-11-21

### Added

- **设计令牌唯一真源**：新增 `apps/web/src/styles/tokens.css`（161 项声明），在 `main.ts` 中**最先**加载；原先分散在 8 个样式文件里的 `:root` 令牌声明（`--ops-*` / `--ops3-*` / `--workspace-*` / `--bg-*` / `--text-*` / `--color-*` 六套家族）收敛到一处，legacy 别名统一在此映射一次。
- **Pro 密度尺度**：新增 15 项 `--density-*` 令牌（表格行高 28px / 带图行 44px、表头 28px、单元格 6px/10px、面板 12px/14px、页面 14px/16px、控件 28px、按钮 26px、图标按钮 24px、侧栏项 26px、状态标签 18px、工具条 36px），并新增 `.ap-page` / `.ap-toolbar` / `.ap-kpi-strip` / `.ap-panel` / `.ap-table` / `.ap-cell--num` / `.ap-cell--stack` / `.ap-pill` / `.ap-empty` 密度原语类。
- **色值闸门**：新增 `npm run verify:web-tokens`（`scripts/check-web-tokens.mjs`）扫描 `apps/web/src/**/*.{vue,css}` 的裸色值，配合 `scripts/web-token-baseline.json` 基线，新增硬编码色值即失败；已挂进 `npm run verify` 链。
- **视觉审计密度预算**：`npm run audit:web-visual` 新增行高 / 面板内边距 / 顶栏高度三项断言，覆盖总览、类目情报、关键词、竞品池、运营行动中心、任务六个重建视图；22 视图全量审计当前为 `overflow=0 contrast=0 density=0`。
- **运行时数据修剪**：新增 `apps/api/src/store/runtime-pruner.ts`，按 task_type 保留队列表终态行、清理任务日志与过期 worker 心跳，挂在 `startServer`（桌面端 `ENABLE_CRON=false` 同样生效），修复长时间运行后切菜单聚合查询变慢。
- **VOC 窗口级聚合**：`review-voc-service` 新增 `ReviewVocWindowStats`，情绪比例、均分与话题改为取整窗口统计而非展示采样，避免被截断的样本被误读为全量。

### Changed

- **界面按 Apple 极简 + Pro 密度重排**：总览去掉 hero 块改为 context strip、9 张经营指标卡合并为单行 KPI 条；类目情报头部收为单行工具条、BSR 看板行高 137px → 49px；关键词新增表单收进抽屉、表格 8 列并成 6 列；竞品池 5 项 KPI 合并为指标条、商品图 52px → 28px、行高 78px → 45px（同屏 7 行 → 13 行）；运营行动中心 4 个头部块合并为工具条 + KPI 条并去重 1 项重复指标、主次列宽改为 1.25 / 0.75；任务页头改单行工具条、看板列头与卡片行高压到 24px。
- **外壳压缩**：顶栏由 94px 两行改为 **36px 单行**，队列 / Worker / 新鲜度状态并入标题区（新鲜度明细收进 tooltip）；侧栏 248px → 216px、项高 37px → 26px；视图容器内边距 24/28px → 14/16px。
- **Element Plus 深度重 skin**：基准字号 13px → 12px、圆角 10px → 6px，表格单元格 5px、输入框 28px、标签 18px、按钮 26px、圆形图标按钮 24px，弹层与抽屉内边距同步压缩；组件库本身不替换。
- **形状与字号收敛**：圆角由 6 档（6/10/14/18/22/28px）收敛为 4 档（6/8/10/12px），字号由 8 档（含 26/28/30/32px 巨型数字）收敛为 6 档（11/12/12.5/13/15/17px）。
- **色值治理**：清理 713 处硬编码色值与 `var(--x, #fallback)` 兜底，全部映射到 `var(--apple-*)`；剩余 170 处历史遗留进入闸门基线，待各视图重排时逐屏清理。
- **VOC 前端工作台**：review VOC / 采集中心 / 复盘证据等前端视图补齐窗口级统计、只读守卫与可访问性反馈。

### Fixed

- **圆形图标按钮越界**：`.el-button` 全局 `padding: 0 10px` 把 Element Plus 圆形按钮撑到 46px，竞品池操作列每行溢出 8px（合计 1183 处），改为 `.el-button.is-circle` 固定 24px 宽高。
- **密度内边距被旧规则压制**：`.compact-scroll td`（特异性 0,1,1）压过裸 `td` 规则，表格行高未按 Pro 尺度下降，已用同特异性覆盖修正。
- **Element Plus 内层输入框被撑高**：全局 `input { min-height: 28px }` 被 select 内层 input 继承，select 涨到 36px 并连带撑高所在行，已让内层 input 交回 wrapper 控制高度。
- **Worker 重启弹黑窗**：`/api/collectors/worker-restart` 通过 `shell: true` 拉起 `cmd.exe`（npm 是 .cmd shim）却没有设 `windowsHide`，Windows 上每次重启 worker 都会弹出一个黑色控制台窗口，并随 worker 存活一直挂着；补上 `windowsHide: true`（映射到 `CREATE_NO_WINDOW`），同时抽出 `workerSpawnOptions()` 并加回归断言。
- **令牌自引用防护**：设计系统契约测试新增两条断言——令牌不得声明为自身（`--apple-label: var(--apple-label)` 会让整套配色静默失效），且色板令牌必须是字面色值。

## [1.3.0] - 2026-11-17

### Added

- **Apple 风格设计体系**：新增 `styles/apple-theme.css` 全局皮肤层（毛玻璃侧栏与顶栏、18px 圆角卡片、发丝线分隔、聚焦环与 reduced-motion 适配），`styles/base.css` 重建为令牌单一真源（中性灰阶、Apple 蓝、连续圆角 6–28px、Apple 缓动）。
- **图表配色单一真源**：新增 `utils/chartTheme.ts`，15 个图表工具模块统一走 `chartPalette` / `chartNeutral` / `chartSurface` / `chartGradient` / `chartTooltipChrome`，清除 157 处硬编码色值与 Tailwind 系渐变阴影，橙色与 CSS 令牌对齐为 `#ff9f0a`。
- **设计系统契约测试**：新增 `styles/appleTheme.test.ts` 与 `utils/chartTheme.test.ts`，锁定令牌值、样式层加载顺序、按钮文字可读性规则、残留类名与图表配色纪律。
- **前端视觉审计工具**：`npm run audit:web-visual` 对库快照起 API、遍历 22 个视图，审计表格单元格溢出与按钮文字对比度（低于 2.5 报警），有发现即退出码 1；`--only <viewKey>` 可单视图复审。

### Changed

- **界面中文化**：利润、库存、Listing 健康、广告工作流、评论 VOC、数据源、规则中心等整屏视图，以及运营行动中心、Agent 运行、采集中心、类目看板等子面板完成汉化；ASIN / BSR / ACOS / Deal / VOC / SOP 与 Agent OS 概念词按领域惯例保留英文。
- **Apple 视觉规范落地**：全局圆角统一为 10 / 14 / 18px 三档，表格、表单、徽章、滚动条、选中态与聚焦环按 Apple 规范重调，Element Plus 组件变量同步覆盖。
- **死代码清理**：删除 `hero-chip`、`topbar-stat*`、`metric-icon`、`metric--*`、`topbar-date` 等 20 余条无组件引用的样式规则。

### Fixed

- **表格布局**：竞品池表格 fixed 布局补齐 7 列显式宽度并设 `min-width: 996px`，BSR 看板首列扩至 88px，操作列按钮间距压到 4px 并扩至 140px，修复列塌陷、文字溢出与圆形图标按钮越界 12px。
- **主色被覆盖**：`--color-primary` 曾被后置 `:root` 覆盖为 `#0866d9`，皮肤层重声明整套 legacy 令牌后恢复 `#0071e3`。
- **按钮文字可读性**：修复容器样式污染按钮文字（面板头、数据源工具栏、店铺账号区）与 Element Plus 禁用态主按钮浅蓝底白字；行动中心「生成洞察」按钮恢复蓝底白字。
- **长文本与窄屏**：报告视图「下一步」列改为块级省略，窄屏工具栏改为堆叠布局，修复移动端标题逐字竖排。

## [1.2.0] - 2026-08-26

### Added

- **Amazon Intelligence Brief 邮件**：SMTP 邮件升级为 720px、table/inline CSS 的 HTML 简报，增加 30 秒执行摘要、合并后的 Critical Alerts、市场 KPI、BSR Top Movers、价格/Coupon/Deal、关键词变化和普通变化汇总。
- **Agent OS Signal Feed**：基于真实 `InsightEvent(RANK_SURGE)` 的组织级 `RANKING_JUMP` 信号、证据展示、状态更新和幂等 `ranking-jump-analysis` Workflow；研究结果保持人工审批边界。
- **macOS ARM64 打包入口**：Electron Builder 增加 `package:mac:arm64`、DMG 目标和 macOS ARM64 Codex 二进制解析；实际 DMG 仍需在 macOS runner 上构建、签名和公证。
- **macOS 安装包运行验收**：工作流在上传 DMG 前，使用隔离 userData 和数据库验证包内应用的页面、初始化登录与业务 API，并清理测试进程。

### Changed

- **邮件信息流**：重点事件统一展示核心变化、Why it matters、Recommended action 和 Dashboard/Listing CTA；原有 Action Center 跟进内容与 Excel 证据继续保留，邮件主题改为 `Amazon Intelligence Brief`。

### Fixed

- **采集数据可信度**：手动同日重抓通过 `forceRefresh` 贯穿队列、Worker 和详情采集器，跳过同日详情缓存；任务完成后清理前端请求/视图缓存，并避免强制任务与同目标普通任务并发写入。
- **发布依赖安全维护（2026-10-19）**：更新 Electron 43.8.0、邮件与受影响的生产依赖，保留 Express 4.x，重新锁定依赖版本。
- **打包内容过滤**：排除本地运行日志，阻止开发环境日志进入安装包。
- **Shadow 预检测试夹具**：使用同步 SQLite 快照准备备份证据，避免测试超时与异步备份任务相互干扰，保留完整性、路径和组织边界断言。

## [1.1.0] - 2026-07-30

### Added

- **多模型连接**：Agent 中心可保存多个 OpenAI、OpenAI-compatible 与 ChatGPT OAuth 连接，并在运行时自由切换主模型、备用模型和 API 协议。
- **ChatGPT OAuth**：桌面 Agent 内置官方 Codex app-server，使用独立登录目录管理 OAuth Token 与刷新；15 个 Amazon 只读工具通过动态工具桥接。

### Changed

- **安全边界**：API Key 统一由 Windows DPAPI 加密，OAuth Token 不进入 Renderer、SQLite 或应用日志；Codex 线程固定为只读沙箱并关闭非业务工具能力。
- **模型运行时**：OpenAI-compatible 连接支持自定义 HTTPS Base URL、Responses / Chat Completions 与供应商模型 ID，当前连接的模型配置同步到 API 运行状态。

### Fixed

- **桌面连接表单**：修复 Vue 响应式对象无法通过 Electron IPC 保存的问题，并补齐字段标签和清晰的连接状态展示。

## [1.0.0] - 2026-07-30

### Added

- **Amazon 单 Agent 闭环**：自然语言任务、强制新鲜度检查、15 个只读工具、证据化结构输出、行动提案、人工审批、幂等执行和组织级审计。
- **真实质量验收**：30 题金标集、顺序运行 CLI、真实组织范围发现、五项 PRD 指标和人工提醒/恢复标注。
- **Electron 桌面端**：API、Agent、Crawler 三个 utilityProcess，Windows safeStorage 密钥管理、旧 SQLite 在线迁移、进程有限重启和 NSIS 安装包。

### Changed

- **运行恢复**：Agent 重启后重新注入内存 Key；Agent/API 中断运行明确失败且不重放写操作，等待采集的 recovery 保持可恢复。
- **严格模型契约**：输出范围与证据字段改为 OpenAI strict structured output 兼容结构，五类行动使用固定 payload。
- **桌面数据与渲染**：修复打包页面空白，正式数据库迁移覆盖 WAL 数据并保留源文件与完整备份。

## [0.6.1] - 2026-07-28

### Added

- **产品运营工作台增强**：补齐 Product Operations、Launch Brief、Validation Tasks、SOP Recommendations、Team Performance 等运营执行面板与配套 API / store / 前端工作区。
- **AI 运行质量与数据新鲜度视图**：新增 `AgentQualityPanel`、`AgentDataFreshness` 及对应服务，帮助运营更快判断 Agent 输出是否可用。

### Changed

- **运营界面重构**：围绕运营信息流重排顶部动作区、概览、商品与任务工作区，统一更简洁的企业化视觉表达与更明确的状态展示。
- **采集与归档细节修正**：修正日报归档测试夹具与采集日志分页实现，保持当前队列状态机和 Element Plus 用法一致。

## [0.6.0] - 2026-07-22

### Added

#### 多租户组织隔离 (Organization Scope)
- **运营数据按 org 隔离**：类目 / 关键词 / 竞品 / 通知 / 运营表补齐 `org_id` 迁移（`store/*-organization-migration*`、`operational-scope-migrations.ts`），历史数据回填到默认组织。
- **路由级隔离测试**：`routes/*-organization-scope.test.ts` 覆盖跨组织读写拒绝路径，防止会话串数据。

#### 规则中心 (Rules Center)
- **`alert_rule_configs` + 运行时**：`store/rule-store.ts` + `schema/rule-schema.ts` + `services/rule-runtime-service.ts` —— 10 条 PRD P0 规则可启停、改阈值、冷却，并生成标准 Insight Event。
- **可运行规则集**：核心词掉页、低库存、ACOS 超标、评分下降、差评聚集、Listing 健康等（`rule-runtime-owned-evaluators.ts`）。
- **API / 页面**：`/api/rules` + `/api/rules/run` + `RulesView.vue` + `stores/rules.ts`。

#### 数据源中心 (Data Sources)
- **连接与同步台账**：`data_source_configs` / `data_source_sync_runs`（`store/data-source-store.ts`）支持 SP-API / Ads API / 公开采集 / CSV / ERP·WMS / 手工六类数据源。
- **CSV/XLSX 导入编排**：`services/data-source-*-import.ts` + `data-source-import-runner.ts` —— 自营日指标、Ads 报表、利润成本、库存假设事务化导入，行级错误 + partial 成功。
- **API / 页面**：`/api/data-sources` + `DataSourcesView.vue` + `stores/dataSources.ts`。

#### 活动排期 (Promotions)
- **`promotion_plans`**：`store/promotion-store.ts` + `types-promotions.ts` —— 多店铺/SKU 活动时间线，派生 `preparation_due` / `active` / `review_due` 等监控态。
- **准备/复盘任务联动**：`POST /api/promotions/:id/tasks` 幂等挂接 workflow task。
- **页面**：`PromotionsView.vue` + `stores/promotions.ts`。

#### 采集中心 (Collectors)
- **采集运维 API**：`routes/collectors.ts` —— `/api/collectors/run|jobs|logs|freshness|queue-stats|worker-status`。
- **快照溯源**：`snapshot-provenance-migrations.ts` + `collection-provenance.ts` —— SERP/BSR 快照补齐 `data_source` / `last_synced_at` / `sync_status`。
- **新鲜度聚合**：`store/collection-freshness-store.ts` + 前端 `CollectorsView.vue` / `stores/collectors.ts`。

#### 店铺账号 (Commerce Stores)
- **组织级店铺主数据**：`commerce_stores`（`store/commerce-store-store.ts` + `types-stores.ts`）记录站点、Seller ID、授权状态与启停。
- **API / 嵌入面板**：`/api/stores` + 数据源页 `StoreAccountsPanel`，SKU 可按店铺归属筛选。

#### 报告工作台归档 (Reports Archive)
- **日报 / 周报 / 月报归档**：`workflow_daily_reports` / `workflow_period_reports`（`store/report-store.ts` + `schema/report-schema.ts`），版本化 Markdown + 覆盖度状态。
- **工作流报告生成**：`reports/daily-workflow-report.ts` / `period-workflow-report.ts` + readiness 缺口归因（`daily-report-readiness.ts`）。
- **PDF 交付**：`reports/report-pdf.ts`（Playwright 打印）+ 前端归档面板（`DailyReportArchivePanel` / `PeriodReportArchivePanel`）。

#### AI Agent 矩阵补齐
- **Product Research**：`POST /api/ai/research-product`（`product-research-agent-service.ts`）—— 类目榜单 + 品牌矩阵切入窗口，候选 ASIN 人工确认入池。
- **Competitor Analyst**：`POST /api/ai/analyze-competitor`（`competitor-agent-service.ts`）—— 事件驱动竞品研判。
- **Report Writer**：`POST /api/ai/create-report`（`report-writer-agent-service.ts`）—— 日报/周报/月报 Markdown + 审批动作摘要。
- **统一策略**：`services/ai-agent-policy.ts` —— 置信度门槛、强制 `needs_human_approval`、禁止低置信度产出 P0。
- **Agent 中心 UI**：`AiAgentsView.vue` + `stores/aiRuns.ts`，运行历史 / 证据 / 失败原因 / 审批动作转任务 + 点赞点踩反馈。

#### 任务闭环增强
- **库存 / 利润计划转任务**：`inventory-task-service.ts` / `profit-action-task-service.ts`，证据绑定 + 幂等 sourceId。
- **执行清单导出**：`task-execution-export.ts` —— 已确认任务 CSV。
- **前端任务工作台**：`composables/useTaskWorkspace.ts` + `components/tasks/*`。

#### 洞察与共享计算
- **快照 Diff 事件**：`insights/listing-diff.ts` / `keyword-snapshot-diff-generator.ts` / `snapshot-diff-events.ts`。
- **Shared 计算模块**：`keyword-rank-matrix`、`category-diff`、`asin-dual-score`、`category-daily-kpis`、`competitor-daily-kpis`、`profit-actions` 及对应 types。

#### 前端经营工作台
- **今日经营概览**：多币种 SKU KPI 聚合、P0/P1 行动条、活动流（`OverviewOperationsPanel` / `OverviewActivityFeed` / `stores/overviewActivity.ts`）。
- **写权限门禁**：`composables/useWriteAccess.ts` + `ReadOnlyNotice.vue`，按角色 capability 控制写操作。
- **竞品趋势 / 类目 Diff / Product Research 面板**：`CompetitorTrendPanel`、`CategoryDiffPanel`、`ProductResearchAgentPanel`。

### Changed

- **README 经营中心表**扩展到规则 / 任务 / 活动 / 数据源 / 采集 / 日报周月报归档等支柱，Agent 矩阵文档化为 7 个确定性 Agent。
- **Tauri 桌面壳版本**从滞后的 `0.4.0` 对齐到 monorepo `0.6.0`（`src-tauri/tauri.conf.json` + `Cargo.toml`）。
- **Windows 开发脚本**：新增 `scripts/start-dev.ps1` / `stop-dev.ps1`。

### Fixed

- **跨组织数据边界**：遗留 monitor / snapshot / notification / daily_report 无 `org_id` 导致的串租户风险，由迁移 + 路由测试兜底。
- **Agent 低置信度 P0**：统一策略层降级为 P1，避免无证据自动抬优先级。

### Tests

- 新增约 60 个测试文件，覆盖组织隔离迁移与路由、规则运行时、数据源导入、活动排期、采集中心、报告 PDF/归档、Agent policy、任务导出与大量前端 util/store 用例。
- 既有 40+ 测试文件同步适配 org scope 与新契约。

### Documentation

- README 顶部版本徽章更新至 **v0.6.0**（2026-07-22）。
- 设计参考：`docs/design/` / `docs/design-references/` 补充运营工作台 UI 草案。

---

## [0.5.0] - 2026-07-08

### Added

#### 自营 SKU 经营中心 (Owned-SKU Operations)
- **SKU 主数据**：`store/product-store.ts` + `store/schema/product-schema.ts` + `routes/products.ts` —— 支持新增自营 SKU，记录 ASIN、站点、品牌、标题、类目、负责人与数据新鲜度。
- **日指标录入**：`POST /api/products/:id/daily-metrics` —— 销售额、订单数、库存天数、广告花费、ACOS、毛利率、BSR、核心词排名、评分、Review 数。
- **风险评分 / 机会评分**：库存风险、销售下滑、广告异常、核心词排名、评分/Review、关联事件压力加权计算；机会评分反向加权。缺失数据不编造结论。
- **页面入口**：侧边栏 `自营 SKU` 视图（`apps/web/src/components/ProductsView.vue` + `api-products.ts`），展示 SKU 列表、当日 KPI、风险/机会分、数据新鲜度与近期指标明细。

#### AI Daily Operator Agent（确定性 + 证据绑定）
- **`/api/ai/daily-brief`**：从 insight events、open workflow tasks、owned-SKU risk scores 生成 PRD 要求的"今日 5 件事"brief。
- **`ai_runs` 表** + `store/ai-run-store.ts`：持久化每次 Agent 调用的输入上下文、输出 JSON、model id、status 与 error。
- **绝不执行自动写操作**：所有推荐动作均带 `needs_human_approval: true`；低置信度 brief 不会产出 P0 动作。当前实现为确定性版本，不调用外部 LLM，不编造缺失字段。

#### Listing Health
- **Listing 快照**：`POST /api/products/:id/listing-snapshots`，抓取自有 SKU 的 listing 文本/图片/QA/Review 反射证据。
- **`/api/listing-health` 6 项检查**：标题关键词覆盖、标题长度/重复、图片覆盖、bullet 覆盖、Review VOC 反映、开放 Q&A 缺口。
- **Listing Optimizer Agent**：`/api/ai/analyze-listing`，确定性输出 + 持久化到 `ai_runs`，所有推荐 approval-gated。
- **侧边栏 `Listing Health` 视图**：队列审查、快照录入、问题检查、Agent 推荐展示。

#### Ads Workflow Diagnostics
- **`ad_daily_metrics` 表**：campaign / ad group / target / search term 维度的 spend、sales、ACOS、ROAS、CPC、CTR、CVR、budget usage 证据。
- **`/api/ads/metrics` + `/api/ads/summary`**：手动 Ads 指标录入 + 确定性 spend-waste / scale-opportunity 诊断。
- **Ads Analyst Agent**：`/api/ai/analyze-ads`，所有推荐 approval-gated。
- **侧边栏 `Ads Workflow` 视图**：campaign target 复盘、指标录入、风险/扩容检查、Agent 推荐。

#### Review VOC
- **`own_product_reviews` 表**：review text、rating、sentiment、topic tags、freshness 证据。
- **`/api/review-voc` + `/api/products/:id/reviews` + `/api/products/:id/review-voc`**：review 录入 + 30 天 VOC 汇总。
- **Review VOC Agent**：`/api/ai/analyze-review-voc`，approval-gated 推荐。
- **侧边栏 `Review VOC` 视图**：SKU triage、topic clusters、最近评论样本、Agent 推荐。

#### Inventory Replenishment
- **`product_inventory_settings` 表**：lead time、safety stock、target stock、MOQ、pack size、supplier、reorder point。
- **`/api/inventory/plans` + `/api/products/:id/inventory-plan` + `/api/products/:id/inventory-setting`**：stockout / reorder / overstock / data-gap 确定性信号。
- **侧边栏 `Inventory` 视图**：补货 triage、阈值编辑、approval-ready 订单数量推荐。

#### Profit Safety Line
- **`product_profit_settings` 表**：purchase cost、freight、FBA fee、referral rate、storage、return loss、target margin、minimum margin、Deal fee 假设。
- **`/api/profit/plans` + `/api/products/:id/profit-plan` + `/api/products/:id/profit-setting`**：current / 10% Coupon / 15% Coupon / Deal 四种价格情景 + minimum-safe 与 target-margin 安全线。
- **侧边栏 `Profit` 视图**：margin-risk triage + 成本假设编辑；**不**做自动 repricing。

#### Identity / Auth
- **`identity-store.ts` + `identity-schema.ts` + `identity-mappers.ts` + `password.ts`**：组织/用户/session/密码哈希（`PASSWORD_ALGO`）的完整 store 层。
- **`/api/auth` 路由 + `auth-service.ts`**：登录/注册/session 管理。
- **10+ 新增 store**：`ads-store.ts`、`inventory-store.ts`、`listing-health-store.ts`、`profit-store.ts`、`review-voc-store.ts`、`sop-store.ts`、`task-store.ts` + 配套 `*-schema.ts`、`workflow-mappers.ts`。
- **10+ 新增 route**：`ads.ts`、`ai.ts`、`auth.ts`、`inventory.ts`、`listing-health.ts`、`products.ts`、`profit.ts`、`review-voc.ts`、`sops.ts`、`tasks.ts`，每个均配套 `.test.ts`。

#### Worker Hardening
- **`runJobWithTimeout` 重构**：`Promise.race` + `AbortController`，超时真正终止采集（之前 setTimeout 调 abort 但不 reject 会被吞）；新增 `runJobWithTimeout` 接受 injectable runner 参数便于测试。
- **`worker.test.ts`**：20ms 超时场景下，runner 必收到 abort 信号且 `runJobWithTimeout` 抛 `AbortError`。
- **环境变量解析统一为 `intEnv()`**：maxRetries / pollInterval / concurrency / jobTimeout / heartbeat，全部带 min/max 边界保护。

#### Shared Package
- **`packages/shared/src/types-products.ts`**：新增 `SerpProductInput` / `SerpSnapshot` / `ProductRanking` 等结构体，前后端共享。
- **`amazon-url.ts` 扩展**：`isAmazonHost` / `assertAmazonUrl` 收纳所有 Amazon 域名变体（`.co.uk` / `.co.jp` / `.de` / `.com.au` 等）。

### Changed

- **类目采集 (`category-pipeline.ts`)**：TopN 完整度从硬阈值改为 ≥95% / ≥80% / <80% 三档（ok/partial/fail），partial 仍保存并记 `BsrSnapshotQuality`。
- **默认 Tab 改为 Overview**：新用户首次打开不再空白。
- **Amazon URL 校验统一**：移除硬编码 `/\.amazon\.\w{2,}$/i` 正则。
- **Vite 编译 `empty <style scoped>` 不计入 descriptor**：新组件必须带至少一条 no-op 规则占位。
- **`start.bat`** 启动脚本刷新，纳入新脚本与端口约定。

### Fixed

- **categoryUrl SSRF 风险**：`validation.ts` 使用 `amazonUrlSchema` 限制仅允许已知 Amazon 域名。
- **Side bar 版本号日期**：`version.ts` 发布日更新至 2026-07-08。
- **LF/CRLF 行尾统一**：全仓改用 LF（`.gitattributes` 强化），避免 Windows 协作时 git 持续警告。
- **Worker 进程挂掉 23h 没起来没人告警**：新增 `worker.ts` 的 `recoverStuckJobs` 启动时回收，提示用户添加 systemd/pm2 自动重启（运维侧）。

### Removed

- **`audit.zip` + `packages.zip`**：v0.4.0 不慎提交的二进制产物（约 11MB），本版本清理。
- **`action-center/prototype/`**：prototype 代码已在 v0.4.0 物理删除；本版本仅补一条 CHANGELOG 备注。

### Tests

- 单元测试数量从 v0.4.0 的 80 个文件 / 715 用例 → v0.5.0 新增约 35 个文件（routes + store + services + worker test），覆盖 10 个新路由、9 个新 store、9 个新 service 的关键路径。
- 新增 `worker.test.ts`：`runJobWithTimeout` 在 20ms 超时下必抛 `AbortError`，且传递给 runner 的 signal 已被 abort。

### Documentation

- **README 重写**：从单一"闭环总览"扩展为 5 个独立功能板块（AI Daily Operator / Listing Health / Ads Workflow / Review VOC / Inventory Replenishment / Profit Safety Line），每节交代 PRD 对应、API 路径、Agent 行为约束、是否自动写操作。
- **目录结构图** 补全所有新 store / route / service 路径。

---

## [0.4.0] - 2026-06-30

### Added

- **Amazon 域名白名单校验**：`packages/shared/src/amazon-url.ts` 新增 `isAllowedAmazonHost` / `assertAmazonUrl`，SSRF 防护（P0）
- **类目采集数据质量分级**：`category-pipeline.ts` TopN 检查改为 ≥95%=ok / ≥80%=partial / <80%=fail，避免 99/100 也整批丢弃（P1）

### Changed

- **Worker 超时可取消**：`AbortController` 替代 `Promise.race`，超时时真正终止采集，写入操作不残留（P0）
- **类目采集写库事务化**：全部写入操作包裹在 `store.runInTransaction()` 中，与关键词采集对齐，防止半截数据（P0）
- **默认 Tab 改为 Overview**：`useAppController.ts` → `activeTab` 默认值从 `"categories"` 改为 `"overview"`，新用户首次打开不再空白（P1）
- **Amazon URL 校验统一**：`competitors.ts` 的 redirect 校验改用 shared `isAllowedAmazonHost`，移除硬编码 `/\.amazon\.\w{2,}$/i` 正则（支持 `.co.uk` / `.co.jp` / `.de`）（P1）

### Fixed

- **categoryUrl SSRF 风险**：`validation.ts` 使用 `amazonUrlSchema` 限制仅允许已知 Amazon 域名（P0）
- **Sidebar 版本号日期更新**：`version.ts` 发布日更新至 2026-06-30

### Removed

- `apps/web/src/components/action-center/prototype/` 整目录（prototype 代码，已物理删除）

### Tests

- 单元测试总数：**80 测试文件 / 715 用例全绿**
- 适配数据质量分级：`category-intelligence.test.ts` 中 duplicate ranks 用例从 "rejects" 改为 "accepts at partial quality"

---

## [0.3.0] - 2026-06-27

### Added

- **Action Center 重写（Variant B 胜出）**：`ActionCenterPanel.vue` 替换为 production 版（634 行），三栏 status 信息架构（TODO / Watching+ReviewPending / Followed+Reviewed+Ignored），单抽屉 + filter 草稿 + retry/refresh 按钮。完整决策记录在 `docs/adr/0006-action-center-variant-choice.md`
- **`action-center/` 12 个新组件**：`InsightEventDrawer` / `InsightScoreBadge` / `AsinGroupCard` / `AsinGroupList` / `BrandPlaybookCard` / `PriceTimelineCard` / `WatchStateSelector` / `StrategyTags` / `AttributionTags` / `ActionCenterKpiCards` / `ReviewQueuePanel` / `InsightEventList`（替换原有散落的 event UI）
- **Brand Playbook 系统**：`apps/api/src/insights/brand-playbook.ts`（357 行）+ `routes/brand-playbooks.ts` + shared 类型（`BrandPlaybookProfile` / `BrandPlaybookPriceBand` / `BrandPlaybookStrongAsin` / `BrandPlaybookActivityFrequency` / `BrandPlaybookCouponIntensity` / `BrandPlaybookNewProductFrequency` / `BrandPlaybookAsinCountChanges` / `BrandPlaybookSurgeCycle`），把"竞品品牌"数据聚合成可读画像（强势 ASIN、价格带、活动频率、优惠券强度、新品节奏、ASIN 数量变化、爆发周期）
- **Worker Store + 任务健康度**：`apps/api/src/store/worker-store.ts` + `store/schema/worker-schema.ts`，采集任务状态机扩展（claim / stuck / recover），配套 `recover-stuck-jobs.mjs` / `insert-stuck-job.mjs` / `push-test-job.mjs` 调试脚本（已迁移到 `tools/`）
- **周期洞察报告（Period Insight Report）**：`apps/api/src/reports/period-insight-report.ts` + `period-insight-ai-summary.ts` + `routes/reports.ts` 新增 `/api/reports/period-insight`，前端 `ReportsView` 集成 `periodInsightReport` prop + AI 摘要触发按钮
- **Insight Report（每日洞察报告）**：`apps/api/src/reports/insight-report.ts` + `routes/insights.ts` 重新整理，分离"今日洞察"和"周期洞察"两条路径
- **`categories/` 子目录重排版**：4 个新组件 `CategoryHeader` / `CategoryKpiCards` / `CategoryLanePanel` / `CategoryInsightStrip` 替代散落的 panel，类目情报页信息密度更紧凑
- **新 drawer**：`CategoryDailyBriefingDrawer`（替代旧 `CategoryDailyBriefingPanel`）+ 改进的 `InsightEventDrawer`
- **新 panel**：`OverviewTopActionsPanel`（概览页顶部行动建议）/ `FreshnessBadge`（数据新鲜度标记）/ `CompetitorPoolKpiCards` / `CompetitorPoolInsightPanel`
- **`useInsightEventsStore`**：新增 `brandPlaybook` / `selectedPriceHistory` / `filters` 草稿协同 / `loadPeriodInsightReport` / `openActionCenterForEvent` action
- **`useCategoryDailyBriefing`**：lane 事件分桶 + 抽屉状态机复用
- **`packages/shared` 新类型**：`BrandPlaybook*` 8 个 + `PeriodInsightReport` / `InsightReport` / `AsinGroup` / `StrategyTag` / `AttributionTag` + `strategy-tags.ts` 模块（独立可测试的标签分类）
- **`docs/adr/`**：架构决策记录目录 + ADR-0006 (Action Center Variant B 选型)
- **`docs/archive/prototype-snapshot/`**：Action Center prototype 三个 variants + 共享组件完整快照（决策已沉淀到 ADR，原目录清理留待用户跳出 sandbox）

### Changed

- **Action Center 信息架构**：从单列表+行内详情（pre-0.3.0）→ 三栏 status 漏斗（Variant B）。漏斗心智模型忠实于 Insight 流程本质
- **AppSidebar 底部版本号**：显示从 `0.2.0` 升到 `0.3.0` + 发布日期
- **`useAppController`** 暴露 `openActionCenterForEvent` / `loadPeriodInsightReport` 给顶部行动建议和报告页 AI 摘要触发
- **类目详情页 4 个筛选 + 分页**从 0.2.0 的设计稿落实到代码（`useCategoryStore` 增加 `bsrTablePage` / `bsrTablePageSize` / `iceTypeFilter` / `dealCouponFilter` + `pagedCategorySnapshots` getter）
- **Prime Day Deal 正则扩展**：在 0.2.0 的 `Prime Big Deal Days` 修复基础上，新增 `Prime Early Access Deal` / `Prime Member Exclusive Deal` / `Prime Exclusive Savings` / `Prime Day Exclusive` 变体（`dealPatterns` + `validPromoText` allowlist 同步），覆盖 Amazon 真实活动文案

### Fixed

- **Coupon / Deal 脏数据残留**（0.2.0 修复的延续）：`preserveKnownCommercialFields` 严格不 fallback 到昨日值，snapshot 状态如实反映
- **`useCategoryDailyBriefing.ts:179` 注释悬空引用**：原本"与 prototype VariantC 一致"在 prototype 目录删除后失效，改为不依赖 prototype 命名的描述

### Tests

- **单元测试总数**：71 测试文件 / **684 用例**（19s，比 0.2.0 的 310 翻一倍）
  - 新增（api）：`brand-playbook` / `worker-store` / `routes/brand-playbooks` / `routes/insight-events` / `routes/insights` / `routes/reports` / `category-pipeline-helpers` / `notifications/content` / `parsers/parser-utils`（+11 deal + 6 coupon）
  - 新增（shared）：`strategy-tags` / `insight-events`
  - 新增（web）：`insightEvents`

### Removed

- `apps/web/src/components/action-center/prototype/`（10 文件 ~75KB）：3 variants + PrototypeSwitcher + NOTES + shared 子目录。**git 索引已清除**（`git rm --cached`），**物理快照归档**到 `docs/archive/prototype-snapshot/`，原目录因 Windows sandbox (Codex) 下 Remove-Item / mavis-trash / send2trash 全部 EPERM 留待用户跳出 sandbox 后手动 `Remove-Item -Recurse -Force` 清理

### Notes

- ADR-0006 记录 Variant B 选型决策 + 次选中从 Variant C 偷的抽屉动画细节，从 Variant A 偷的 KPI 排布降级逻辑
- prototype 物理清理是 v0.3.0 收尾唯一手动步骤（用户跳出 sandbox 后一行 `Remove-Item`）
- 4 处 `package.json` 版本同步 0.2.0 → 0.3.0；`apps/web` / `apps/api` 里 `@amazon-monitor/shared` 依赖版本同步

---

## [0.2.0] - 2026-06-24

### Added
- **竞品池页 UI 重写**：`CompetitorsView` 顶部加 5 个 KPI 卡片（总竞品数 / 核心 / 新进 / 价格波动 / 高优先跟进），右侧加"竞品洞察建议"面板（重点关注 ASIN + 价格活跃 / 促销中 / 核心分层三项统计）
- **类目情报页 UI 重写**：拆分为 `CategoryHeader` + `CategoryKpiCards` + 三个 `CategoryLanePanel`（Movers / Promotions / Fading）+ `CategoryInsightStrip` + `CategoryBoardPanel` + `CategoryDailyBriefingDrawer`，对照截图重排版
- **详情抽屉 class 命名统一**：`.briefing-drawer*` / `.briefing-tag` / `.briefing-image-fallback` → `.drawer-*`
- **类目情报页 lane 卡片可点击打开详情**：复用 `useCategoryDailyBriefing` 的 `drawer` 状态，事件详情走 event mode 抽屉
- **其他信号洞察条**：`Review 增长 Top 品牌` / `价格下降最多` / `近期风险提示` 三个箭头变 button，点击跳到 BSR 表格并预置筛选
- **侧边栏底部显示版本号**：v0.2.0 + 发布日期，点击跳转本文件
- **CHANGELOG.md**：本文件，Keep a Changelog 格式
- **apps/web/src/constants/version.ts**：版本号单一来源，从根 package.json 静态导入
- `useCategoryDailyBriefing` 追加 8 个字段：`moversEvents` / `promotionsEvents` / `fadingEvents` / `couponEndCount` / `dealEndCount` / `activityEndRankDropCount` / `reviewGrowthTopBrands` / `yesterdayKpiDelta` / `priceDropTopItems` / `allInsightCards`
- `useCompetitor` / `useCompetitors` 暴露 `competitorKpis` / `competitorInsightSuggestion` getter
- `useCategoryStore` 追加 `bsrTablePage` / `bsrTablePageSize` / `iceTypeFilter` / `dealCouponFilter` + `pagedCategorySnapshots` getter

### Changed
- **类目情报页 BSR 表格加 4 个筛选**：ICE TYPE / Deal-Coupon / 排名窗口 / 搜索框；新增 20 条/页分页器，筛选变更自动 reset page=1
- **`preserveKnownCommercialFields` 删除 coupon/deal 脏数据 fallback**：`couponText` / `dealBadge` 严格反映今天 parser 真实输出（null 就是 null），不再回退到昨日值
- `categories/prototype/` 8 个文件删除（Variant A/B/C 已被新版 CategoriesView 吸收）
- 11 个旧 Category* panel 删除（ActivityPanel / BrandMatrixPanel / DailyBriefingPanel / IntelligencePanel / InsightsPanel / MovementPanel / PriceHistoryPanel / QualityPanel / SignalsPanel / SummaryMetrics / ReviewGrowthPanel）
- 3 个旧 CategoryMonitor* 文件删除（创建 / 启停类目表单迁到 CategoryHeader 的 ⚙️ 管理模态）
- 3 个情报子组件删除（OverviewStage / FocusQueue / SignalIntensity）
- `composables/useCategoryOverviewStage.ts` 删除
- **样式清理**：`dashboard.css` 删除 `.briefing-*` / `.insight-card*` / `.intel-stage-*` / `.review-growth-*` / `.monitor-summary` / `.opportunity-*` / `.price-radar-*` / `.signal-feed-*` / `.daily-briefing` 等孤儿规则共 ~830 行
- `parser-utils.ts` `dealPatterns` 正则扩展：增加 `prime\s+big\s+deal\s+days?` / `prime\s+early\s+access\s+deal` / `prime\s+member\s+exclusive\s+deal` / `prime\s+exclusive\s+savings` / `prime\s+day\s+exclusive` 变体，4 处文件（`parser-utils.ts` + 3 个 inlined parser）同步
- `validPromoText` allowlist 同步扩展同样的变体
- 4 处 `package.json` 版本 0.1.0 → 0.2.0；`apps/web` / `apps/api` 中 `@amazon-monitor/shared` 依赖版本同步
- App.vue 删除 `CategoriesPrototype` DEV-only 分支（生产 / DEV 统一走 `CategoriesView`）
- `useAppController` 暴露 `createCategory` / `toggleCategory`，给 CategoryHeader 管理模态用
- `useCategoryDailyBriefing` 的 `icons` 参数改为可选（defaults undefined）
- `CategoryBoardPanel.vue` 加分页 + 新筛选；store 的 `pagedCategorySnapshots` getter 自动 clamp 越界 page

### Fixed
- **Prime Day Deal 字段未抓到**：`dealPatterns` 正则此前只匹配 `prime day deal` 单日变体，无法识别 Amazon 实际活动文案 "Prime Big Deal Days"（多日）、"Prime Early Access Deal"、"Prime Member Exclusive Deal" 等。修复后 snapshot.dealBadge 不再为 null，deal_start / deal_end 事件能正确触发
- **coupon / deal 脏数据残留**：`preserveKnownCommercialFields` 在今天 parser 返回 null 时回退到昨日 coupon/deal 值，导致商品实际无 coupon 但数据库 couponText / couponValue / couponRate 仍是历史值；coupon_end / deal_end 事件因此永远不触发。修复后 coupon 状态如实反映，下一轮采集即可自愈
- `CompetitorDrawerPanel` 类型断言缺失导致 `vue-tsc` 报错（`title` 属性不接受 `string | null`）
- `.briefing-kpi` / `.briefing-main-grid` 等媒体查询块中残留的孤儿 class 引用清理
- `dealPatterns` 正则 `\b[$€£¥]` 在字符串开头的 `$` 处不形成 word boundary（这是 JS word boundary 语义限制，本 PR 不修，仅在测试中以 % 形式覆盖）

### Tests
- `parser-utils.test.ts`：新增 11 个 `dealPatterns` + 6 个 `couponPatterns` 用例（含 Prime Big Deal Days 等变体）
- `category-pipeline-helpers.test.ts`（新建）：16 个 `validPromoText` 用例 + 9 个 `preserveKnownCommercialFields` 回归用例（**关键**：今天 parser 返回 null 时 couponText / dealBadge 必须为 null）+ price/rating/review fallback 容错 + 跨 ASIN 行为 + 首次采集
- 单元测试总数：287（api）+ 19（shared）+ 4（web）= **310 测试全绿**

### Removed
- `apps/web/src/components/CategoryActivityPanel.vue`
- `apps/web/src/components/CategoryBrandMatrixPanel.vue`
- `apps/web/src/components/CategoryDailyBriefingPanel.vue`（被新版 CategoriesView 吸收）
- `apps/web/src/components/CategoryIntelligencePanel.vue`
- `apps/web/src/components/CategoryInsightsPanel.vue`
- `apps/web/src/components/CategoryMonitorOverview.vue`
- `apps/web/src/components/CategoryMonitorPanel.vue`
- `apps/web/src/components/CategoryMonitorTable.vue`
- `apps/web/src/components/CategoryMovementPanel.vue`
- `apps/web/src/components/CategoryOverviewStage.vue`
- `apps/web/src/components/CategoryFocusQueuePanel.vue`
- `apps/web/src/components/CategorySignalIntensityPanel.vue`
- `apps/web/src/components/CategoryPriceHistoryPanel.vue`
- `apps/web/src/components/CategoryQualityPanel.vue`
- `apps/web/src/components/CategorySignalsPanel.vue`
- `apps/web/src/components/CategorySummaryMetrics.vue`
- `apps/web/src/components/ReviewGrowthPanel.vue`
- `apps/web/src/composables/useCategoryOverviewStage.ts`
- `apps/web/src/components/categories/prototype/`（8 个文件）
- `data/amazon-monitor.sqlite.bak-20260609-*`（22 MB 过时备份）
- `output/playwright/*.png` / `tmp-ui-check/*` / `.playwright-mcp/*`（Playwright 临时产物）

### Notes
- "较昨日 N"差值本次先以 `null` 占位显示 `-`，等后端补 `yesterdayKpiSnapshot` 字段（`/api/categories/:id/detail` 响应包追加，或新增 `/api/kpi-diff?date=` 端点）；store / composable 已有预留位，无需前端再改
- "Coupon 结束" 等事件需要至少一次完整 `npm run collect:category` 触发，让上一次 parser 输出的真实状态覆盖历史脏数据
- 项目从本版本起按 SemVer 管理：bug fix → PATCH，新功能 / UI 改进 → MINOR，破坏性 API 变更 / 升级依赖 → MAJOR

---

## [0.1.0] - 2026-05-01

### Added
- 初始发布：Node 22.12+ / Vue 3 / Express 4 / Playwright / SQLite monorepo
- 类目 / 关键词 / 竞品 / 概览 / 预警 / 通知 / 报告 / 日志 8 个 Tab
- BSR 快照采集、关键词排名监控、竞品入池、活动事件跟踪
- Playwright 截图保存到 `data/collector-screenshots/`（采集失败容错）
- 缓存键包含版本号和日期，解析器升级后自动失效
- SQLite 嵌套事务用 SAVEPOINT（见 `apps/api/src/store/sql-utils.ts`）
- 路由注册顺序：固定路径（如 `/collect/run`）在参数路径（如 `/:id`）之前
- 35 个测试文件、333 个测试用例，参数化 SQL，全程零 `any`
- 全部 View 组件 `defineAsyncComponent` 懒加载，ECharts 走 manual chunks
- AUDIT_REPORT.md 记录 46 项审计
