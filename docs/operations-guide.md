# 部署与运维指南

[返回简体中文主文档](../README.md) · [功能与架构指南](feature-guide.md)

以下命令除特别说明外均在仓库根目录执行。首次安装依赖、构建共享包与 Agent 包、安装 Chromium 的步骤见主文档。

Electron 桌面版已停止维护。后续数据库迁移和部署验收以独立 API 与 Worker 为准。

[构建部署](#构建和部署) · [CLI 与备份](#cli-采集备份与-shadow-验证) · [采集配置](#采集说明) · [Worker](#worker-与队列) · [通知](#通知发送配置) · [故障排查](#故障排查)

## 构建和部署

### 构建生产版本

```bash
npm run build
npm run build:release    # 清理旧产物后构建可发布版本
npm run verify            # 构建、单测、浏览器测试和生产依赖门禁
npm run test:release-gates # 发布门禁脚本的单元测试
npm run verify:openapi-routes # 双向检查 Express 路由与 OpenAPI operation
npm run verify:web-bundle  # 检查入口 CSS/JS 体积预算
```

### 启动生产服务

构建完成后，API 服务会自动托管前端静态文件：

```bash
npm start
```

访问：[http://127.0.0.1:4000](http://127.0.0.1:4000)。另开终端运行编译后的 Worker：

```bash
node --no-warnings apps/api/dist/worker.js
```

API 默认绑定 `127.0.0.1`；需要外部访问时，可在部署进程环境中配置 `HOST`，并配合反向代理。生产进程使用 `NODE_ENV=production`。

> 💡 **提示**：API 服务会自动检测并托管 `apps/web/dist` 目录，无需额外配置。

### Windows 打包与发布门禁

在 Windows 构建 NSIS 安装器，产物位于 `release/electron/`：

```bash
npm --workspace @amazon-monitor/desktop run package:win
```

包扫描、签名、运行时与安装验收命令：

```bash
npm run verify:package     # 检查 app.asar 未包含源码、测试、映射、数据库、环境、Cookie、日志或密钥文件
npm run verify:signature   # 检查 win-unpacked 可执行文件；本地无证书时给出兼容性提示
npm run verify:signatures  # 按桌面版本选择主 EXE；加 --installer 时同时检查 NSIS 安装器
npm run verify:package-runtime # 启动隔离 win-unpacked，检查真实页面/API 就绪并清理进程树
npm run verify:package-agent-runtime # 启动隔离 win-unpacked，验证真实 Agent bridge/模型/工具链路
npm run verify:package-notification-runtime # 启动隔离 win-unpacked，验证 userData .env 到 SMTP 通知的真实边界
npm run verify:package-api-recovery # 强杀 API utility，验证同端口重启、Renderer 和三进程状态恢复
npm run verify:package-agent-crawler-recovery # 分别强杀 Agent/Crawler utility，验证 Renderer、API 和状态恢复
npm run verify:package-install # 临时目录静默安装、运行已安装 EXE、再静默卸载
npm run verify:package-install-recovery # 安装当前 NSIS 后，在安装目录 EXE 上执行 recovery 和通知配置矩阵
npm run verify:package-upgrade # 临时目录覆盖安装，验证 userData 数据保留后再卸载
npm run collect:release-evidence # 输出版本、SHA-256、大小和签名状态的无秘密证据 JSON
npm run verify:release-evidence # 复核证据对应的当前文件、哈希和签名状态
# 如有上一版本安装器，可执行真实跨版本覆盖验收
npm run verify:package-upgrade -- --previous-installer="release/electron/Amazon Monitor Setup 1.0.0.exe"
npm run verify:release     # 执行包扫描、Web 体积、签名和真实运行时门禁
```

生产发布必须在 Windows 签名环境中显式开启严格门禁：

```powershell
$env:REQUIRE_CODE_SIGNATURE = "true"
npm run verify:release

# 已生成 NSIS 安装器时，额外验证安装器签名
$env:REQUIRE_INSTALLER_SIGNATURE = "true"
npm run verify:release:win
```

严格模式只接受 Authenticode 状态 `Valid`；无证书的本地 `win-unpacked` 会失败，这是预期结果。通过 electron-builder 的 `CSC_LINK` / `CSC_KEY_PASSWORD` 注入证书和密码，不要把证书、密码或 `.env` 放进仓库或安装包。

Windows 发布 CI 先执行根级 `npm run verify`（生产构建、全量单测、浏览器测试、备份演练、发布门禁和生产依赖审计），再使用 `npm --workspace @amazon-monitor/desktop run package:win` 生成当前版本安装器，随后执行 `npm run verify:release:win`，并额外完成安装、恢复、升级、卸载和证据校验；同时强制验证 `win-unpacked/Amazon Monitor.exe` 和 `Amazon Monitor Setup <desktop-version>.exe`。仓库中的 `.github/workflows/windows-release-verify.yml` 仅支持手动触发，证书从 GitHub Actions secrets 注入。

`verify:package-runtime`、`verify:package-agent-runtime`、`verify:package-notification-runtime`、`verify:package-api-recovery` 和 `verify:package-agent-crawler-recovery` 在 Windows 上执行：前者启动隔离 `win-unpacked`，检查真实 API/渲染页面就绪；Agent smoke 在同一隔离边界内配置临时本地 OpenAI 兼容流式模型，通过真实 preload/API 创建 Agent run，验证规划、freshness、模型和工具调用，在缺失新鲜度时进入 `waiting_approval`，批准 L2 recollect 后创建 recovery run，重复批准复用同一 execution，并检查 SSE 回放、审计导出、进程状态和输出脱敏；notification smoke 在隔离 userData 写入不含真实凭据的 `.env`，通过真实 API 创建邮件计划，并由本地假 SMTP 完成认证、收件和 MIME 数据接收，同时确认 SMTP 密码不出现在进程输出；API recovery smoke 会强杀 API utility，再验证原 Renderer origin 上的 readiness、bootId、页面和三 utility 状态恢复；Agent/Crawler recovery smoke 会识别三个 NodeService utility，排除持有监听端口的 API，分别强杀剩余两个并验证同一 Renderer、API readiness、三角色状态和替换进程恢复。所有 smoke 都会清理进程树与临时 userData。`verify:package-runtime` 同时支持 macOS；其余 smoke 在非 Windows 环境默认输出 skipped。设置对应的 `REQUIRE_PACKAGE_RUNTIME`、`REQUIRE_PACKAGE_AGENT_RUNTIME`、`REQUIRE_PACKAGE_NOTIFICATION_RUNTIME`、`REQUIRE_PACKAGE_API_RECOVERY` 或 `REQUIRE_PACKAGE_AGENT_CRAWLER_RECOVERY` 后，不支持的平台会视为失败。

`verify:package-install` 仅在 Windows 执行：它把当前版本 NSIS 安装器安装到随机临时目录，复用页面级运行时 smoke 检查已安装 EXE 的真实 API 和渲染页面，然后静默卸载并确认安装目录为空。测试使用独立的 `--user-data-dir`，不会清理或修改现有 AppData；临时目录会在成功或失败后清理。`verify:package-install-recovery` 在同一安装目录流程中进一步调用 Agent approval、API、Agent/Crawler recovery 和 notification runtime smoke，确认安装版资源路径、userData `.env` 发现、审批/recovery、SMTP 配置传递、端口固定和三 utility 重启边界与 `win-unpacked` 一致。

`verify:package-upgrade` 在同一隔离目录先写入代表旧版的 SQLite 表结构和标记，由当前 EXE 启动完成迁移，再覆盖安装、再次启动并卸载；它会确认 `priority=C`、`org_id=1` 等迁移结果以及标记在各阶段仍存在。传入 `--previous-installer=...` 时，首轮会先安装指定旧版本，再执行当前版本覆盖安装，形成真实跨版本验收（旧版本只需完成安装，运行时验收落在当前版本）。两种模式都验证用户数据与安装目录分离，完成后仍会清理整个临时根目录。

`collect:release-evidence` 只写入版本、路径、文件大小、SHA-256、Authenticode 状态、builder-debug.yml 指纹和构建提交号，不包含证书、密码或 `.env`。`verify:release-evidence` 会重新读取当前产物，核对必需文件、大小、哈希、签名状态、已知 artifact 类型和 release root 路径边界，避免上传与实际构建不一致或越界读取的证据。Windows CI 会在成功或失败后将证据 JSON 和 builder 调试元数据上传为 14 天 artifact，便于复核失败构建。

### macOS ARM64 打包

桌面端已增加 Apple Silicon ARM64 DMG 构建入口：

```bash
npm --workspace @amazon-monitor/desktop run package:mac:arm64
```

在 Agent 全量类型检查通过后，该命令会生成 `release/electron` 下的 macOS ARM64 DMG，并使用 `@openai/codex-darwin-arm64` 运行 Codex app-server。macOS 构建必须在 macOS runner 或 Mac 机器上执行；正式分发还需要 Developer ID 签名与 notarization。当前 Windows 主机只能完成源码、类型和打包配置验证，不能直接产出 macOS 安装包。

仓库提供 `.github/workflows/macos-arm64-package.yml` 手动工作流；在 GitHub Actions 中运行 `workflow_dispatch` 后，构建出的未签名 DMG 会作为 artifact 下载。正式对外发布时，再配置 Developer ID 签名和 notarization。

macOS 工作流在上传 DMG 前执行 `npm run verify:package-runtime`，使用隔离 userData 和数据库启动包内应用，验证页面、登录、业务 API 与就绪状态，并清理测试进程。

## CLI 采集、备份与 Shadow 验证

无需启动 Web 服务，直接运行采集任务：

```bash
npm run collect          # 采集全部（关键词 + 类目）
npm run collect:keyword  # 仅采集关键词
npm run collect:category # 仅采集类目
npm run worker           # 启动 Worker 处理队列任务
npm run backup:db        # 创建完整性校验后的 SQLite 快照
npm run backup:db -- --output D:\backups\amazon-monitor.sqlite
npm run backup:db -- --keep 7 --verify-restore
npm run verify:db-backup -- --input D:\backups\amazon-monitor.sqlite
npm run verify:db-backup-drill # 使用隔离 WAL fixture 演练备份、恢复和数据保留
npm run collect:sp-api-shadow-evidence -- <collector-config.json> --output=<evidence.json>
npm run verify:sp-api-shadow-evidence -- <evidence.json>
npm run verify:sp-api-shadow-preflight -- <config.json> --production-db=<production-db-path> --backup=<backup-path> --user-data=<shadow-userData> --production-user-data=<production-userData> --runtime-db=<shadow-db-path> --require-wal --max-wal-mb=512 --max-total-mb=1024
npm run assemble:sp-api-shadow-package -- --source-dir=<evidence-input-directory> --output=<new-package-directory>
npm run verify:sp-api-shadow-package -- <evidence-package-directory> # 校验真实 Shadow 证据包、SHA-256 和脱敏边界
```

> 💡 **提示**：CLI 命令适合服务器定时任务或快速测试采集功能。
> Worker 重启时会回收旧版无租约任务与已过期租约；生产环境可使用 systemd / PM2 守护进程。

`backup:db` 使用 SQLite 原生备份 API 从运行中的数据库生成快照，先执行完整性校验再落盘；目标文件已存在时会拒绝覆盖。默认写入数据库旁的 `backups/` 目录。`--verify-restore` 会把快照恢复到隔离临时库并重新打开校验，不触碰线上库；`--keep N` 才会按修改时间保留最新 N 个 `amazon-monitor-*.sqlite`，未显式指定时不会删除旧备份。也可以用 `verify:db-backup` 对已有快照单独执行恢复演练。

`verify:db-backup-drill` 使用编译后的 API 备份模块创建隔离 WAL 数据库，验证快照完整性、标记数据保留、恢复重开和 WAL/SHM sidecar 清理；不会读取或修改真实业务数据库。

### PostgreSQL 数据库和迁移

独立 API、Worker 和采集 CLI 使用 PostgreSQL 16 或更新版本。它们读取同一套 `DATABASE_URL` 或 `PGHOST`、`PGPORT`、`PGDATABASE`、`PGUSER` 配置。通过 PostgreSQL 密码文件提供密码。默认 schema 是 `amazon_monitor`，可用 `DATABASE_SCHEMA` 指定。首次启动会在空 schema 创建业务表。

Docker Compose 默认启动 `amazon-monitor`（API/Web）与 `amazon-monitor-worker`（独立队列 Worker）两个服务。生产模式 `/api/ready` 默认要求 Worker 心跳可用；只做只读 API 的部署可显式设置 `WORKER_REQUIRED=false`，不要让采集产品在没有 Worker 的情况下显示为就绪。

空库生产环境首次初始化管理员前，在 API 进程环境设置一次性 `AMAZON_MONITOR_SETUP_TOKEN`（Compose 会映射为 `DESKTOP_SETUP_TOKEN`），然后打开登录页的“初始化账号”并提交该令牌。有效令牌允许通过 Docker/反向代理完成初始化；管理员创建或首次登录后，bootstrap 入口即关闭。已有环境可由管理员在侧栏账号区打开“成员与权限”，创建成员、调整角色、停用账号或重置密码；停用/重置会撤销该用户的现有会话。

迁移现有库时，先停止写入 SQLite 的服务并备份源库。目标 schema 须为空缺，导入成功后再启动 API 和 Worker。使用 Docker Compose 时，可以先配置 `POSTGRES_PASSWORD`，再执行 `docker compose up -d postgres` 单独启动数据库。

```powershell
npm run migrate:db:postgres -- data/amazon-monitor.sqlite amazon_monitor
```

每次导入使用一个尚未存在的 schema。命令读取 SQLite 的一致性快照，按表通过 `COPY` 导入，创建索引和外键，恢复自增序列，并核对每张表的行数后提交。任一步失败都会回滚目标 schema。旧版本缺少的表和列按当前 schema 补齐，已知历史列随原数据保留。评论全文索引根据评论原文重建。

迁移命令使用 `PATH` 中的 `psql`，读取 `PGDATABASE` 等 PostgreSQL 客户端环境变量。SQLite 备份命令用于迁移前的源库。PostgreSQL 日常备份使用与服务端版本兼容的 `pg_dump`，恢复演练可用 `pg_restore` 导入隔离数据库。

连接隔离 PostgreSQL 数据库后，可运行 `npm run verify:db:postgres`。该命令独立创建临时 schema，验证 API 登录、仪表盘、队列锁、Worker 消费和评论检索。

## 采集说明

生产采集入口是 `apps/api/src/amazon/` 下的 Playwright 采集器：

- 按关键词配置打开 Amazon 搜索结果页
- 解析 ASIN、标题、图片、商品链接、搜索页价格、Coupon、Deal、评分、评论数、Sponsored、Prime、配送文案
- 如果 Amazon 返回验证码、自动访问拦截或页面没有商品卡片，任务会记录失败日志，并在 `data/collector-screenshots` 保存排查截图
- 不做假数据兜底，不生成虚构竞品
- 普通定时采集可复用同一 Worker 内当日的详情缓存以控制负载；界面发起的“重抓”会携带 `forceRefresh=true`，重新访问商品详情页，并在任务完成后清理前端请求/视图缓存再加载结果
- 同一目标同一业务日的强制重抓不会与正在执行的普通任务并发，而是等待前一任务结束后再执行，避免交叉写入同日快照

### 运行阈值与保留期配置

```bash
# 关键词 SERP 广告位挤压事件阈值（当日广告占比较前 7 天上升的百分点；
# 达到 2 倍阈值时事件升级为 P1）
# AMAZON_ADS_PRESSURE_THRESHOLD_POINTS=15

# 类目品牌集中度信号阈值（Top20 CR3 日环比上升的百分点；
# 达到 2 倍阈值记 high）
# AMAZON_BRAND_CONCENTRATION_THRESHOLD_POINTS=10

# Worker 保留期自动清理：启动即执行一次，之后每 N 小时执行（0 关闭周期清理）
# AMAZON_RETENTION_INTERVAL_HOURS=24
# AMAZON_RETENTION_LOG_DAYS=180
# AMAZON_RETENTION_SCREENSHOT_DAYS=30
```

配置后可在采集中心验证：
- 广告挤压 / 品牌集中度事件出现在行动中心洞察事件列表；
- 「执行明细」头部显示关键词 partial 率与执行明细清理按钮；
- 「详情页重试记忆」面板显示冷却中的 ASIN、浏览器池复用统计、详情缓存命中率；
- 健康面板显示类目采集质量、缺口明细与可执行建议。

### 采集运行观测接口

采集中心的面板与以下只读接口一一对应，排障时可直接调用（均按组织隔离，需登录会话）：

| 接口 | 作用 |
| --- | --- |
| `GET /api/collectors/limits` | 进程实际生效的采集参数（超时/并发/缓存/页数/阈值/保留期），核对 `.env` 是否生效 |
| `GET /api/collectors/throughput?days=7` | 按天/任务类型/站点聚合任务数、失败数、翻页数、卡片数与平均耗时 |
| `GET /api/collectors/queue-summary` | 各任务类型 pending/processing/failed 数量与最老 pending 等待分钟数 |
| `GET /api/collectors/keyword-coverage?days=7` | 关键词任务 partial 次数/占比与高频 partial 关键词 |
| `GET /api/collectors/bsr-quality-summary?days=7` | 类目快照质量 ok/partial/empty 计数 |
| `GET /api/collectors/bsr-quality-issues?days=7` | partial/empty 的具体类目、日期与缺口原因 |
| `GET /api/collectors/detail-cache` | 详情缓存命中/加载次数（关键词与类目分列） |
| `GET /api/collectors/browser-pool` | 浏览器池启动/复用统计 |
| `GET /api/collectors/failure-summary?days=7` | 失败分布（按任务类型/归一化错误/按天趋势） |
| `GET /api/collectors/overview` | 一次返回队列/吞吐/类目质量/关键词覆盖/详情缓存汇总（桌面端与 Agent 首屏） |
| `GET /api/collectors/alerts` | 派生运行告警（队列卡住/失败率/类目质量/关键词 partial/详情缓存/自动清理关闭） |
| `GET /api/categories/:id/brand-quadrant?date=YYYY-MM-DD` | 品牌价格/口碑四象限（中位价/中位评分、四格品牌名、机会位清单；按快照实时重算） |

### Review 补采通道

Review 采集由「近期主通道 + 三类补采」组成，补采全部可独立关闭，且任何一类补采失败只损失该补采（封锁仍中止整轮）：

| 通道 | 触发条件 | 配置 |
| --- | --- | --- |
| 差评补采 | 近期样本负面评论达到阈值（默认 3 条） | `AMAZON_REVIEW_CRITICAL_PAGES`（默认 1，0 关闭） |
| Top 补采 | 近期样本偏少（默认 < 5 条） | `AMAZON_REVIEW_TOP_PASS_PAGES`（默认 1） |
| 五星补采 | 近期样本好评占比低于阈值（默认 60%）且样本 ≥5 | `AMAZON_REVIEW_TOP_STAR_PAGES`（默认 0 关闭）、`AMAZON_REVIEW_TOP_STAR_POSITIVE_SHARE` |

五星补采用于近期差评集中时平衡 VOC 样本；开启会增加请求量，建议与 `AMAZON_REVIEW_MIN_REQUEST_INTERVAL_MS`、熔断/冷却参数一起评估。

### 采集告警判定规则

`GET /api/collectors/alerts` 与健康面板顶部的告警横幅使用同一套规则：

| 告警 | 触发条件 | 级别 |
| --- | --- | --- |
| `queue_stuck` | 队列最久等待 ≥ `AMAZON_QUEUE_STUCK_MINUTES`（默认 60） | warning |
| `failure_rate` | 近 7 天失败率 ≥30%，且任务数 ≥5 | warning |
| `bsr_quality` | 近 7 天类目 ok 率 <80%（有样本） | warning |
| `keyword_partial` | 近 7 天关键词 partial 率 ≥25%，且任务数 ≥3 | warning |
| `detail_cache_low` | 详情缓存读取 ≥10 次且命中率 <20% | info |
| `top_star_frequent` | 近 30 天五星补采触发率 ≥25%，且评论采集 ≥5 次 | info |
| `keyword_render_gap` | 某关键词近 7 天 ≥2 天 SERP 覆盖率 <75% | warning |
| `retention_disabled` | `AMAZON_RETENTION_INTERVAL_HOURS=0` | info |

warning 排在 info 前面，最多在面板展示 3 条；减少误报可通过调整 `AMAZON_QUEUE_STUCK_MINUTES` 或放宽对应的质量/阈值配置。


健康面板顶部依次展示 Worker 状态、队列等待、近 7 天吞吐、失败率、类目质量、关键词覆盖、详情缓存与健康评分；底部「查看采集参数（生效值）」可直接核对上表第一项。


### 采集调优参数

可通过环境变量调整采集行为（Windows PowerShell 示例）：

```powershell
# 超时与重试
$env:AMAZON_COLLECT_TIMEOUT_MS="90000"
$env:AMAZON_COLLECT_DETAIL_TIMEOUT_MS="15000"
$env:AMAZON_COLLECT_SEARCH_RETRIES="3"
$env:AMAZON_COLLECT_SEARCH_RETRY_DELAY_MS="2500"

# 并发控制
$env:AMAZON_WORKER_CONCURRENCY="2"              # Worker 并行处理 job 数
$env:AMAZON_COLLECT_KEYWORD_CONCURRENCY="3"      # 关键词采集并发数
$env:AMAZON_COLLECT_CATEGORY_CONCURRENCY="1"     # 类目采集并发数
$env:AMAZON_COLLECT_DETAIL_CONCURRENCY="5"       # 商品详情页并发数

# 详情页熔断：连续多少个详情页失败后停止本任务的详情补采（0 = 关闭）
$env:AMAZON_COLLECT_DETAIL_FAILURE_LIMIT="5"

# 想量化限流时的收益，可运行本地 fixture 基准（不访问真实 Amazon）：
#   npm run benchmark:detail-breaker
# 输出关闭/开启熔断两种场景的耗时与请求数。

# 想测量真实采集的相位耗时与跨任务详情缓存复用（只采集、不写库）：
#   npm run diagnose:collection -- --keyword "ice maker" --pages 3
#   npm run diagnose:collection -- --keywords "ice maker,nugget ice maker" --pages 1
# 默认 marketplace 守卫设为 warn（地理跳转只告警）；输出 list/detail 耗时与数据完整度。
# 注意：这是真实 Amazon 请求，请低频使用（例如每次调优跑一轮），
# 连续多次探测会触发 Amazon 封锁（实测同一天多次探测后 page 1/2 都被拦截），
# 封锁时诊断脚本会按 page-guards 的规范错误失败并保存 data/collector-screenshots 截图。

# 延迟与等待
$env:AMAZON_COLLECT_DETAIL_SETTLE_MS="300"
$env:AMAZON_COLLECT_PAGE_DELAY_MS="3000"
$env:AMAZON_BESTSELLER_SCROLL_DELAY_MS="600"
$env:AMAZON_COLLECT_WAIT_NETWORK_IDLE="false"

# 资源拦截（先保持默认值，再根据采集完整度调整）
$env:AMAZON_COLLECT_BLOCK_RESOURCES="true"
$env:AMAZON_COLLECT_CATEGORY_BLOCK_RESOURCES="true"
$env:AMAZON_COLLECT_CATEGORY_BLOCK_IMAGES="false"

# 搜索结果懒加载补采（Amazon 首屏只渲染一部分卡片，其余滚动后追加）
$env:AMAZON_SEARCH_EXPECTED_CARDS="48"           # 一页期望的卡片数，达到即停止滚动
$env:AMAZON_SEARCH_SCROLL_PASSES="8"             # 每次最多滚动几轮；0 = 只读首屏
$env:AMAZON_SEARCH_SCROLL_DELAY_MS="500"         # 每轮滚动后的等待
$env:AMAZON_SEARCH_STABLE_PASSES="2"             # 连续几轮没有新增卡片就结束

# 采集器会先读结果头（如 "1-16 of over 10,000 results"）：首屏已满一页就不再滚动
# （实测美国版式每页 16 条、滚动不追加），并把每页条数/结果总数写入
# amazon_keyword_serp_summary。按 16 条/页换算：覆盖 Top 100 约需 crawlPages=7。

# 市场错配守卫：Amazon 会按出口 IP 跳转站点（例如 amazon.com → amazon.sg）。
# strict（默认）拒绝把境外市场的价格/排名写进监控；warn 只记一次日志继续；off 关闭。
$env:AMAZON_MARKETPLACE_FIDELITY="strict"
# 需要目标市场数据时给采集配出口代理：
$env:AMAZON_COLLECT_PROXIES="http://user:pass@host:port"

# 支持的市场（关键词/类目/竞品手加入池）：
#   amazon.com / amazon.ca / amazon.co.uk / amazon.de / amazon.fr
#   amazon.it / amazon.es / amazon.co.jp / amazon.com.au
# 抓取时会按站点自动设置浏览器时区与货币偏好；地理跳转由上面的守卫拦截。
#
# 配送位置按站点自动选邮编（美国站读 AMAZON_ZIP_CODE，其余站点可用
# AMAZON_ZIP_CODE_CA/_UK/_DE/_FR/_IT/_ES/_JP/_AU 覆盖）：
#   amazon.com 97201 · amazon.ca M5V 2T6 · amazon.co.uk SW1A 1AA · amazon.de 10115
#   amazon.fr 75001 · amazon.it 00144 · amazon.es 28001 · amazon.co.jp 100-0001 · amazon.com.au 2000
# 采集中心「运行范围」也可选「仅竞品评论」把竞品评论任务排入 Worker 队列；
# 「全部采集」不包含竞品评论（评论页风控最严，需显式触发）。
# 竞品 Review 采集（默认只覆盖追踪中的 Top 5 竞品，按 核心/上升/活动/观察 排序）：
#   npm run collect:competitor-voc
#   npm run collect:competitor-voc 10
# 与自有商品 Review 共用风控：进程级节奏控制、每 ASIN 新鲜度 TTL、封锁冷却与熔断。
# 目标数量用 AMAZON_COMPETITOR_VOC_MAX_TARGETS 调整。
#
# 浏览器进程复用：任务之间保持一个 Chromium 热进程（省每任务约 1s 启动），
# 空闲 AMAZON_BROWSER_IDLE_MS 后关闭；配置了代理池时自动禁用（避免沿用旧出口）。
#   AMAZON_BROWSER_REUSE=true
#   AMAZON_BROWSER_IDLE_MS=60000
#
# 详情页失败冷却：同一 ASIN 连续失败 N 次后，冷却期内不再打开它的详情页（成功一次即清除）：
#   AMAZON_DETAIL_RETRY_FAILURES=2
#   AMAZON_DETAIL_RETRY_COOLDOWN_HOURS=24
#
# Review 有用评论补采：最近评论少于阈值时，额外请求一页 sortBy=helpful（新品/低评论量商品）：
#   AMAZON_REVIEW_TOP_PASS_THRESHOLD=8
#   AMAZON_REVIEW_TOP_PASS_PAGES=1
# Review 差评补采：最近一页差评少于阈值时，额外请求一页 filterByStar=critical：
#   AMAZON_REVIEW_CRITICAL_NEGATIVE_THRESHOLD=3
#   AMAZON_REVIEW_CRITICAL_PAGES=1
# 某站点多次设置失败后会进入冷却（默认 5 分钟），冷却期内新的采集任务跳过 ZIP 设置；
# 用 AMAZON_ZIP_COOLDOWN_MS 调整（0 = 每次都重试）。

$env:PLAYWRIGHT_HEADLESS="true"
```

基础配置见 [`.env.example`](../.env.example)。上述数值是调优示例；实际默认值见 [采集配置源码](../apps/api/src/amazon/config.ts)。

## Worker 与队列

Worker 使用独立的任务取消、租约、重试与心跳机制。

- **可中断超时**：`runJobWithTimeout` 使用 `Promise.race` + `AbortController`，超时后取消采集。任务超时由 `AMAZON_WORKER_JOB_TIMEOUT_MS` 控制，默认 10 分钟。
- **可注入 runner**：`runJobWithTimeout(store, job, timeoutMs, runner)` 接受自定义 runner，便于 `worker.test.ts` 用 20ms 假 runner 验证 abort 路径
- **统一环境变量解析**：`intEnv(name, default, min, max)` 取代裸 `Number(process.env.…)`，所有 env 都有边界保护
- **租约恢复**：启动时回收旧版无租约任务和已过期租约；运行中定期续租与回收，按重试次数重新排队或终止任务。
- **心跳可观测**：每 5s 写 `amazon_worker_heartbeat`（workerId / pid / host / startedAt / version / lastJobId / lastStatus），UI 顶栏绿/红点直接读这张表
- **多 lane 并行**：默认 2 个 lane 共享队列，每 lane 独立 `claimNextJob` + `AbortController`

## 通知发送配置

系统支持在后台创建每日通知计划，按 `Asia/Shanghai` 时间每天定时发送当日日报到邮箱或飞书。
通知计划、发送日志、正文、HTML 和 Excel 附件均归属当前组织；后台定时扫描可处理所有组织的到期计划，但每次投递只读取计划所属组织的数据。

### 邮件通知（SMTP）

邮箱使用真实 SMTP，不做模拟发送：

```powershell
$env:SMTP_HOST="smtp.example.com"
$env:SMTP_PORT="465"
$env:SMTP_SECURE="true"
$env:SMTP_USER="sender@example.com"
$env:SMTP_PASS="your-smtp-password"
$env:SMTP_FROM="sender@example.com"
```

桌面 EXE 不会把邮箱凭据打进安装包。安装版优先读取 `%APPDATA%\Amazon Monitor\.env`，也支持将 `.env` 放在 EXE 同目录；修改后重启 EXE 生效。

邮件正文使用 `Amazon Intelligence Brief` HTML 模板：先展示 30 秒执行摘要，再按事件归并 Critical Alerts，随后给出市场变化、BSR Top Movers、价格/Coupon/Deal、关键词动向和压缩后的普通变化；已有 Insight Event 会继续保留 What happened / Why it matters / Recommended action 和 Action Center 跟进信息。邮件仍附带完整 Excel 证据，未配置公开地址时不会伪造 Dashboard 链接。

如果需要邮件中的 Dashboard CTA，配置：

```powershell
$env:PUBLIC_BASE_URL="https://amazon-monitor.example.com"
```

邮件 CTA 会带 `source=email` 和报告日期参数；商品卡片沿用已采集的 Amazon listing 链接，完整历史和普通变化仍以 Web/Excel 为准。

### 飞书通知

飞书使用群机器人 Webhook，通知计划的目标填写完整 Webhook URL：

```text
https://open.feishu.cn/open-apis/bot/v2/hook/xxxxxx
```

邮箱会直接附带 Excel 文件。飞书机器人不能直接上传本地附件；如果需要在飞书消息里打开同一份 Excel，给服务配置一个可访问地址：

```powershell
$env:PUBLIC_BASE_URL="https://amazon-monitor.example.com"
```

配置后，飞书日报会包含 `PUBLIC_BASE_URL/api/reports/daily.xlsx?date=YYYY-MM-DD` 下载链接。

## Category Best Sellers 采集配置

类目情报模块使用真实的 Amazon Best Sellers 页面，不使用模拟数据。

```powershell
$env:AMAZON_COLLECT_CATEGORY_RETRIES="3"
$env:AMAZON_COLLECT_CATEGORY_BLOCK_RESOURCES="true"
$env:AMAZON_COLLECT_CATEGORY_BLOCK_IMAGES="false"
$env:AMAZON_COLLECT_CATEGORY_CONCURRENCY="1"
$env:AMAZON_BESTSELLER_SCROLL_DELAY_MS="600"
$env:AMAZON_BESTSELLER_SCROLL_PASSES="12"
$env:AMAZON_BESTSELLER_STABLE_PASSES="4"
```

- `AMAZON_COLLECT_CATEGORY_RETRIES`：重试临时 Amazon 错误或空卡片页面
- `AMAZON_COLLECT_CATEGORY_BLOCK_RESOURCES`：阻止 Best Sellers 页面的字体/媒体请求以减少等待时间
- `AMAZON_COLLECT_CATEGORY_BLOCK_IMAGES`：阻止产品图片加载；默认 `false`，以保持商品图 URL 稳定。
- `AMAZON_COLLECT_CATEGORY_CONCURRENCY`：多个类目并行采集数（默认 1）

### 类目采集数据质量分级

`category-pipeline.ts` 把 TopN 完整度从"硬阈值"改为三档：

- **ok**（≥95%）：完整快照，正常入库
- **partial**（≥80%）：写入数据但记 `BsrSnapshotQuality.partial`，UI 显示 ⚠️ 提醒
- **fail**（<80%）：抛出 `StrictBsrCountError`，记录失败及质量信息，不作为成功快照入库。

存在缺失排名或重复排名时，即使数量达标也会降级为 `partial`。

## 故障排查

### 采集失败

检查 `data/collector-screenshots/` 目录查看失败时的页面截图，常见原因：

- Amazon 返回验证码（需要调整采集频率或 IP）
- 网络超时（增加 `AMAZON_COLLECT_TIMEOUT_MS`）
- 页面结构变化（需要更新选择器）

### Worker 离线

- 检查 `/api/collect/worker-status`：`alive: false` 表示没有有效心跳；先确认已另开终端运行 `npm run worker`。
- 启动后会回收旧版无租约任务及过期租约；生产环境可使用 systemd / PM2 守护。
- `/api/ready` 默认把 Worker 标记为 `not_required`（桌面端和独立 Worker 模式）；设置 `RUN_WORKER=true` 时会把 Worker 心跳作为就绪门槛，离线或 stale 会返回 503。

### 性能优化

先检查数据完整度和失败原因，再调整并发、超时、页面间隔与资源拦截。

- Worker 默认 2 路并行，类目默认 1 路，详情页默认 3 路。
- 类目字体和媒体请求默认拦截，类目图片默认保留，避免影响商品图 URL 稳定性。
- 普通任务可使用同日详情缓存；排查旧数据时使用界面的“重抓”入口。
- 调优后核对商品数量、排名覆盖、价格、评分与评论字段，不以耗时缩短代替质量检查。

### 数据库位置

源码运行连接 PostgreSQL。让 API、Worker 和 CLI 指向同一数据库和 schema，详见 [PostgreSQL 数据库和迁移](#postgresql-数据库和迁移)。

备份运行中的数据库时使用 `npm run backup:db`，并通过 `verify:db-backup` 演练恢复，保留 SQLite WAL 模式下的一致性。

## 发布流程

仓库遵循 [Keep a Changelog](https://keepachangelog.com/) + [Semantic Versioning](https://semver.org/)：

1. 根目录与 5 个工作区的 `package.json` 同步更新版本号。
2. 同步更新所有工作区内部的 `@amazon-monitor/*` 依赖版本与 `package-lock.json`。
3. `apps/web/src/constants/version.ts` → `VERSION_RELEASE_DATE`
4. 在 [更新日志](../CHANGELOG.md) 顶部追加新版本小节，同时更新主 README 的版本徽章。
5. 执行 `npm run verify` 和目标平台打包验收；发布提交与推送按团队流程执行。
6. `gh release create vX.Y.Z --notes-file CHANGELOG.md` 生成 GitHub Release

完整 ADR 见 [架构决策](adr/)。两个平台的工作流见 [Windows 发布验证](../.github/workflows/windows-release-verify.yml)和 [macOS ARM64 打包](../.github/workflows/macos-arm64-package.yml)，均需手动触发。
