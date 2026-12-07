<div align="center">

<h1>Amazon Monitor</h1>

<p><strong>Amazon 关键词竞品价格与排名监控系统</strong></p>
<p>从关键词与类目采集，到竞品洞察、SKU 经营与人工确认的 AI 行动。</p>

<p>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-1.24.0-2563eb?style=flat-square" alt="版本 1.24.0"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-22.12%2B-339933?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.12.0 及以上"></a>
  <a href="apps/web/package.json"><img src="https://img.shields.io/badge/Vue-3-4FC08D?style=flat-square&amp;logo=vuedotjs&amp;logoColor=white" alt="Vue 3"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&amp;logo=typescript&amp;logoColor=white" alt="TypeScript 5.9"></a>
  <a href="apps/api/src/store/db.ts"><img src="https://img.shields.io/badge/SQLite-Node.js_%E5%86%85%E7%BD%AE-003B57?style=flat-square&amp;logo=sqlite&amp;logoColor=white" alt="Node.js 内置 SQLite"></a>
  <a href="apps/desktop/package.json"><img src="https://img.shields.io/badge/Electron-43-47848F?style=flat-square&amp;logo=electron&amp;logoColor=white" alt="Electron 43"></a>
</p>

<p>
  <a href="https://github.com/facron2004/amazon-monitor/actions/workflows/windows-release-verify.yml"><img src="https://img.shields.io/badge/Windows_x64-NSIS-0078D4?style=flat-square" alt="Windows x64 NSIS 打包"></a>
  <a href="https://github.com/facron2004/amazon-monitor/actions/workflows/macos-arm64-package.yml"><img src="https://img.shields.io/badge/macOS_ARM64-DMG-000000?style=flat-square&amp;logo=apple&amp;logoColor=white" alt="macOS ARM64 DMG 打包"></a>
</p>

<p><strong>简体中文 · 主文档</strong> · <a href="README.en.md">English</a></p>

<p>
  <a href="#项目简介">项目简介</a> ·
  <a href="#核心功能">核心功能</a> ·
  <a href="#采集与数据质量">采集与数据质量</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#配置说明">配置说明</a> ·
  <a href="#构建与桌面打包">构建与打包</a> ·
  <a href="#近期版本亮点">版本亮点</a> ·
  <a href="#文档导航">文档导航</a> ·
  <a href="CHANGELOG.md">更新日志</a>
</p>

</div>

## 项目简介

Amazon Monitor 是面向 Amazon 运营团队的本地优先工作台。系统通过 Playwright 采集搜索结果页、Best Sellers 榜单与商品详情页，把公开市场信号和自营 SKU 指标、规则、AI 建议串成可跟进、可复盘的运营链路。

- **本地优先**：支持 Web 与 Electron 桌面两种运行方式；业务数据、历史快照和审计记录保存在本机 SQLite，默认不向外部服务共享。
- **9 个站点**：支持 US / CA / UK / DE / FR / IT / ES / JP / AU，价格按站点币种展示，配送位置按站点自动选择邮编。
- **组织隔离**：关键词、类目、竞品、报告和任务按组织隔离，写操作在后端做角色能力校验。
- **人工确认**：规则和 Agent 只产出建议与提案，写操作必须经人工审批后才执行。

```mermaid
flowchart LR
  A["搜索页 / BSR 榜单 / 详情页 / CSV-XLSX 导入"] --> B["Playwright 采集 · 解析 · 风控与质量分级"]
  B --> C["SQLite 快照、事实、新鲜度与证据"]
  C --> D["规则、Diff、信号与洞察事件"]
  D --> E["总览 / 类目情报 / 竞品池 / 运营行动中心"]
  E --> F["Agent 建议与人工审批"]
  E --> G["任务、SOP、活动、报告与通知"]
  F --> G
```

## 核心功能

侧栏共 22 个主视图，分为「监控视图」（10）、「跟进视图」（6）、「系统工具」（6）三组；利润与广告视图按角色能力隐藏。

| 模块 | 能力 |
| --- | --- |
| 关键词监控 | 采集搜索排名、价格、Coupon、Deal、评分与评论，展示徽章、近月购、市场容量与结果头、竞争强度（广告位 / 徽章 / 券）、历史趋势和每日变化 |
| 类目情报 | 采集 Best Sellers Top100，生成榜单 Diff、品牌矩阵（价格带、推荐位、月购热度、五星占比）、新品黑马与价格活动雷达，输出类目日报 |
| 竞品池 | 支持手动、CSV、BSR 与 Agent 证据候选入池；多维度排序、价格带筛选、新品标记，跟踪 ASIN、品牌、价格活动与买家评论主题 |
| 自营 SKU 经营 | 按业务日期聚合销售、广告、库存、利润、Listing 与评论 VOC，输出风险与机会评分及 SKU 360 视图 |
| 运营行动中心 | 组织异动事件、ASIN 案卷、任务、活动排期与 SOP，记录执行、复盘与自动复盘结论 |
| AI Agent | 7 类业务 Agent，运行审计与质量反馈；桌面 Agent 支持自然语言任务、只读工具、人工审批与事件回放 |
| 数据源与采集中心 | CSV/XLSX 导入、SP-API 只读同步、同步历史与行级错误；Worker 心跳、队列、数据新鲜度、采集健康评分与失败分析 |
| 报告与通知 | 日报、周报、月报归档，支持 PDF / Markdown / Excel，以及 SMTP 与飞书通知 |

### AI Agent 矩阵

| Agent | 主要用途 |
| --- | --- |
| 每日运营助理（AI Daily Operator） | 根据当日事件、开放任务与 SKU 风险整理“今日 5 件事” |
| 选品研究（Product Research） | 分析类目、品牌、价格带与候选 ASIN，生成立项验证草案 |
| 竞品分析（Competitor Analyst） | 研判竞品价格、排名、Review 与活动变化 |
| Listing 优化（Listing Optimizer） | 基于已有证据生成标题、Bullet、图片与 A+ 改写草案 |
| 广告分析（Ads Analyst） | 识别浪费、否词候选与放量机会 |
| 评论洞察（Review VOC） | 提炼评论主题、供应商整改、客服与新品机会 |
| 报告撰写（Report Writer） | 汇总经营报告、事件与待审批动作 |

桌面 Agent 还支持自然语言任务、OpenAI / OpenAI-compatible / ChatGPT OAuth 连接、Amazon 只读业务工具、人工审批与事件回放。详细接口及证据规则见[功能与架构指南](docs/feature-guide.md)。

## 采集与数据质量

### 支持站点

| 站点 | 域名 | 币种 | 默认配送邮编 |
| --- | --- | --- | --- |
| 美国 | `amazon.com` | USD | 97201 |
| 加拿大 | `amazon.ca` | CAD | M5V 2T6 |
| 英国 | `amazon.co.uk` | GBP | SW1A 1AA |
| 德国 | `amazon.de` | EUR | 10115 |
| 法国 | `amazon.fr` | EUR | 75001 |
| 意大利 | `amazon.it` | EUR | 00144 |
| 西班牙 | `amazon.es` | EUR | 28001 |
| 日本 | `amazon.co.jp` | JPY | 100-0001 |
| 澳大利亚 | `amazon.com.au` | AUD | 2000 |

抓取时会按站点设置浏览器时区、货币偏好与配送位置；`AMAZON_MARKETPLACE_FIDELITY` 守卫会拦截地理跳转，避免把境外市场的价格与排名写进监控。

### 详情页信号

详情页除 BSR、价格与评分外，还会回填以下公开信号，并贯通关键词快照、类目快照与竞品池：

- 推荐位徽章（Amazon's Choice / Best Seller / Overall Pick / New Release）与「x+ bought in past month」
- 评分分布（5★–1★ 占比）、上架时间（`dateFirstAvailable`）
- 卖家 / 配送方、库存状态
- Listing 资产：A+ 内容、商品视频、品牌故事

### 采集质量与健康

- **质量分级**：BSR 快照按期望条数、去重 ASIN、排名覆盖与起始排名分为 `ok` / `partial` / `empty`，partial 数据仍会保存并标记缺口原因（如 `Missing ranks: 91-100`）。
- **健康评分**：采集中心给出 0–100 的采集健康分，由失败率、冷却中的详情页、Review 补采触发率、详情耗时占比、关键词 partial 率、类目采集 ok 率、详情缓存命中率、浏览器复用率等扣分项构成，并给出可执行的下一步建议。
- **失败分析**：按任务类型统计失败率与趋势，并把错误文本归一化后聚合出高频失败原因。
- **覆盖下钻**：关键词 partial 会细分到具体关键词，类目缺口细分到具体类目与连续天数。
- **耗时与缓存**：逐日列表 / 详情耗时趋势、详情缓存命中率（按关键词与类目分来源统计）、浏览器池启动 / 复用 / 空闲关闭计数。

### 采集性能

- 详情页结果在进程内跨任务共享，按日期 + 站点 + 配送范围分键，重跑同日任务可直接复用。
- 任务之间保持一个热 Chromium 进程（空闲超时关闭；配置代理池时自动禁用）。
- 配送 ZIP 设置失败、详情页连续失败都会进入冷却，避免每轮重复付页面加载成本；连续失败还会触发 job 级熔断，保留已解析的列表行。
- 接近 Worker 时间预算时会先落库已采集数据（partial commit），而不是整单丢弃。
- 搜索结果按结果头判断首屏是否已满页，已满页就不再执行无效滚动。

### 保留期与清理

- Worker 启动即执行一次、此后按 `AMAZON_RETENTION_INTERVAL_HOURS`（默认 24h，0 关闭）清理超期执行日志与诊断截图。
- 默认保留：执行日志 180 天、失败截图 30 天；采集中心也提供手动清理按钮。

## 数据与 AI 边界

- 页面采集失败会记录原因与排查截图；缺失指标明确显示数据缺口，不生成虚构竞品或经营结果。
- 金额按站点币种统计；Agent 记录证据来源、日期和新鲜度，过期或不完整数据会降低置信度。
- 外部模型调用默认关闭，Agent 与报告摘要分别启用；业务建议需人工确认。
- SP-API 只读连接默认关闭，启用前需完成真实店铺 Shadow 对账与验收，详见[真实数据底座说明](docs/PRD_V0.7_REAL_DATA_FOUNDATION.md)。

## 快速开始

### 1. 准备环境并安装依赖

需要 **Node.js ≥ 22.12.0**、**npm ≥ 10**，以及可访问目标 Amazon 站点的网络。项目使用 Node.js 内置的 `node:sqlite`。

```bash
git clone https://github.com/facron2004/amazon-monitor.git
cd amazon-monitor
npm ci
npm run build:shared
npm run build:agent
node node_modules/playwright/cli.js install chromium
```

### 2. 按需配置环境变量

基础页面和手动采集不需要模型 Key 或邮件账号。需要通知、调度或自定义数据库路径时，将 [`.env.example`](.env.example) 复制到根目录 `.env`，再填写对应配置。

Windows PowerShell：

```powershell
if (-not (Test-Path -LiteralPath .env)) { Copy-Item -LiteralPath .env.example -Destination .env }
```

macOS / Linux：

```bash
test -f .env || cp .env.example .env
```

已有 `.env` 时直接编辑，保留原有数据库路径和账号配置。

### 3. 启动 Web、API 与 Worker

在第一个终端启动开发服务：

```bash
npm run dev
```

在第二个终端启动采集队列 Worker：

```bash
npm run worker
```

| 入口 | 默认地址 |
| --- | --- |
| Web 开发页面 | [http://127.0.0.1:5188](http://127.0.0.1:5188) |
| API 服务 | [http://127.0.0.1:4000](http://127.0.0.1:4000) |
| 就绪检查 | [http://127.0.0.1:4000/api/ready](http://127.0.0.1:4000/api/ready) |
| OpenAPI 文档 | [http://127.0.0.1:4000/api/openapi.json](http://127.0.0.1:4000/api/openapi.json) |

`npm run dev` 启动 API 与 Web，Worker 独立消费队列。Windows 完成依赖与浏览器准备后，也可使用 `start.bat` 启动 API、Web 和 Worker，使用 `stop.bat` 停止。

`start.bat` 启动前会先检查 PostgreSQL：按 `.env` 的 `DATABASE_URL` / `PGHOST`+`PGPORT` 探测端口，连不上时自动启动本机 PostgreSQL（Windows 服务或 WSL 发行版），再用真实登录探针确认可用后才拉起 API；不可达或登录失败会直接给出排查提示并退出，而不是等到 API 超时。数据库跑在 WSL 里时，脚本会额外挂一个后台 `wsl.exe` 客户端保持该发行版存活——WSL 在最后一个客户端退出约一分钟后会关停整个发行版，PostgreSQL 与已建立的连接会一起断开且不会自动重连；`stop.bat` 会一并清理这个后台客户端。手动执行 `wsl --shutdown` 或系统休眠唤醒后若虚拟机被关停，需要重新运行 `start.bat`。

API 文档只在开发模式或设置 `EXPOSE_API_DOCS=true` 时暴露；生产构建（`NODE_ENV=production`）默认返回 404。

### 4. 完成首次使用

1. 打开 Web 页面，按初始化提示创建首个管理员并登录。生产空库部署需先在 API 环境设置一次性 `AMAZON_MONITOR_SETUP_TOKEN`，初始化页会要求提交该令牌；完成初始化后入口自动关闭。
2. 使用“开始监控配置”向导检查 Worker、批量添加关键词并启动首轮基线采集，也可在关键词或类目页添加监控配置。
3. 点击“采集当前”或“采集全部”，在采集中心查看任务与 Worker 状态；采集任务支持取消、失败重试和真实分页。
4. 查看快照、趋势和异动，将需要跟进的事件转成任务。管理员可从侧栏账号区进入“成员与权限”，创建成员、调整角色、停用账号或重置密码。
5. 按需导入 SKU 指标，配置报告和通知计划。

系统不会自动填充演示数据；首次采集前的空状态属于正常情况。

## 配置说明

下面按「服务与数据库」「采集与运行阈值」「Agent、报告与数据源」分组列出常用配置。

`.env` 只加载服务端白名单中的键，`.env.example` 里列出的配置项都在白名单内；`VITE_*` 由 Vite 读取。

### 服务与数据库

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `4000` | API 监听端口 |
| `DB_PATH` | `data/amazon-monitor.sqlite` | 源码运行的数据库位置；自定义相对路径按进程工作目录解析 |
| `SQLITE_BUSY_TIMEOUT_MS` | `10000` | SQLite 写锁等待上限 |
| `ENABLE_CRON` | `true` | 定时采集、通知及同步调度开关 |
| `RUN_WORKER` | `false` | 是否由 API 进程启动 Worker；默认使用独立 Worker |
| `PUBLIC_BASE_URL` | 未设置 | 邮件 Dashboard 入口与飞书 Excel 下载链接的公开地址 |
| `VITE_DEV_API_PROXY_TARGET` | `http://127.0.0.1:4000` | Web 开发代理目标；修改 API 端口时可只设 `VITE_DEV_API_PORT` |
| `SMTP_*` / `FEISHU_WEBHOOK` | 未设置 | 邮件与飞书通知通道，详见运维指南 |

### 采集与运行阈值

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `AMAZON_COLLECT_KEYWORD_CONCURRENCY` | `2` | “采集全部”时并行采集的关键词数量 |
| `AMAZON_COLLECT_CATEGORY_CONCURRENCY` | `1` | 类目采集并发（榜单页更敏感，保持保守） |
| `AMAZON_COLLECT_TIMEOUT_MS` / `AMAZON_COLLECT_DETAIL_TIMEOUT_MS` | `30000` / `15000` | 列表页 / 详情页单次超时 |
| `AMAZON_COLLECT_DETAIL_CACHE_ITEMS` | `5000` | 进程级详情缓存条目上限（0 关闭） |
| `AMAZON_BROWSER_REUSE` / `AMAZON_BROWSER_IDLE_MS` | `true` / `60000` | 任务间复用热浏览器；空闲超时后关闭，配置代理池时自动禁用 |
| `AMAZON_DETAIL_RETRY_FAILURES` / `AMAZON_DETAIL_RETRY_COOLDOWN_HOURS` | `2` / `24` | 同一 ASIN 连续失败后的详情页冷却 |
| `AMAZON_ZIP_COOLDOWN_MS` | `300000` | 某站点配送邮编设置失败后的冷却时间 |
| `AMAZON_MARKETPLACE_FIDELITY` | `strict` | 地理跳转守卫：`strict` 拒绝错市场数据，`warn` 只告警，`off` 关闭 |
| `AMAZON_ADS_PRESSURE_THRESHOLD_POINTS` | `15` | 广告位挤压事件阈值（当日广告占比相较前 7 天上升的百分点） |
| `AMAZON_BRAND_CONCENTRATION_THRESHOLD_POINTS` | `10` | 品牌集中度信号阈值（Top20 CR3 日环比上升的百分点，2 倍记 high） |
| `AMAZON_RETENTION_INTERVAL_HOURS` / `_LOG_DAYS` / `_SCREENSHOT_DAYS` | `24` / `180` / `30` | 保留期自动清理周期与保留天数 |

### Agent、报告与数据源

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `AGENT_SDK_ENABLED` | `false` | 外部 Agent 模型调用开关 |
| `AGENT_RUN_TIMEOUT_MS` | `600000` | 整次 Agent 运行时限（1 秒–30 分钟）；API 与桌面 OAuth 路径共用，超时终止并阻止迟到提案 |
| `AGENT_MODEL_PRICING_JSON` | `{}` | 精确模型 ID 到每百万 Token 的 USD 费率对象；使用服务商实际费率，缺用量/费率保持未计价 |
| `INSIGHT_REPORT_LLM_ENABLED` | `false` | 报告外部 AI 摘要开关 |
| `SP_API_CONNECTOR_ENABLED` | `false` | SP-API 只读连接开关 |
| `DATA_SOURCE_CREDENTIALS_KEY` | 未设置 | 数据源凭据加密密钥（32 字节，Base64），由部署侧密钥管理提供 |

模型开关、模型名称与 Key 可写入 `.env`，也可作为进程环境变量注入；桌面模型连接在 Agent 中心配置。模板值与源码默认值的区别、SMTP、飞书、采集调优和备份用法见[部署与运维指南](docs/operations-guide.md)。

## 构建与桌面打包

构建全部工作区后，API 会托管 `apps/web/dist`：

```bash
npm run build
# 服务端 API / Worker / 采集 CLI 连 PostgreSQL：先配置 DATABASE_URL（或 PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD）
npm start
```

访问 [http://127.0.0.1:4000](http://127.0.0.1:4000)。需要处理队列时，另开终端运行 `node --no-warnings apps/api/dist/worker.js`（同样需要数据库配置）。

> **数据库**：独立 API / Worker / 采集 CLI 使用 PostgreSQL——启动时会建 schema（`store/postgres-schema.sql`）并补索引，缺 `DATABASE_URL` / `PGDATABASE` 会直接报错退出。只有 Electron 桌面版与单元测试用内置 SQLite，无需任何数据库配置。改动 SQL 或表结构后先跑两道闸门：`npm run verify:db:postgres-sql`（方言 / 非 sargable / 逐行往返）、`npm run verify:db:postgres-schema`（表结构漂移，需可达 PG）；端到端回归用 `npm run verify:db:postgres` 与 `npm run verify:db:postgres-routes`（真实 PG + 全路由冒烟）。

| 目标 | 命令 |
| --- | --- |
| Windows x64 NSIS 安装器 | `npm --workspace @amazon-monitor/desktop run package:win` |
| macOS Apple Silicon DMG | `npm --workspace @amazon-monitor/desktop run package:mac:arm64` |
| Windows 安装包与运行时验收 | `npm run verify:release:win` |

桌面产物输出到 `release/electron/`。macOS 打包需要 Mac 或 macOS runner；当前工作流产出未签名 DMG。页首的两个平台徽章对应手动触发的 GitHub Actions 工作流，签名、安装、升级和恢复验收详见[发布说明](docs/operations-guide.md#构建和部署)。

## 开发与验证

| 命令 | 用途 |
| --- | --- |
| `npm run dev:api` / `npm run dev:web` | 单独启动 API / Web |
| `npm test` | 串行运行 shared、agent、api、web、desktop 五个工作区的单元测试 |
| `npm run test:browser` | 运行 Playwright 浏览器测试；缺少 Chromium 时自动安装 |
| `npm run typecheck` | 构建 shared、API 和 Web，并检查类型 |
| `npm run verify:openapi-routes` | Express 路由与 OpenAPI 双向契约检查 |
| `npm run audit:web-visual` | 表格溢出、按钮文字对比度与密度预算视觉审计 |
| `npm run verify:web-tokens` | 硬编码色值闸门，拦截绕过设计令牌的新色值 |
| `npm run agent:eval` | 使用已配置环境运行 Agent 金标评测 |
| `npm run review:eval` / `npm run review:eval:embedding` | Review 检索质量与 Embedding 评测 |
| `npm run data:coverage` | 生成数据覆盖报告 |
| `npm run diagnose:collection` | 真实采集相位耗时与完整度诊断（只采集、不写库） |
| `npm run benchmark:detail-breaker` | 本地 fixture 验证详情熔断收益（不访问真实 Amazon） |
| `npm run collect` / `collect:keyword` / `collect:category` | 直接采集全部 / 关键词 / 类目 |
| `npm run collect:review-voc` / `collect:competitor-voc` | 采集自有商品 / 竞品评论 |
| `npm run backup:db` / `verify:db-backup` | 生成经过完整性校验的 SQLite 备份 / 校验备份 |
| `npm run verify` | 全量发布门禁：生产构建、脚本类型检查、路由契约、单测、Web 包体与色值闸门、SP-API Shadow 证据、备份演练、浏览器测试与依赖审计 |

提交前按项目约定完成检查：

```bash
npx tsc --noEmit --project apps/api/tsconfig.json
npx vue-tsc --noEmit --project apps/web/tsconfig.json
npm test
```

编码约定、依赖方向和迁移流程见 [AGENTS.md](AGENTS.md)。API 保持 Express 4.x，数据库嵌套事务使用 SAVEPOINT。

## 项目结构

```text
amazon-monitor/
├── apps/
│   ├── api/       # Express API、采集 Pipeline、Worker、SQLite Store、通知与报告
│   ├── web/       # Vue 3 运营工作台（22 个主视图）
│   ├── agent/     # Agent 编排、只读工具、Workflow 与评测
│   └── desktop/   # Electron 主进程、桥接与安装包
├── packages/
│   └── shared/    # 共享领域契约、业务规则与纯函数
├── scripts/       # 启停、数据校验、基准与发布验收脚本
├── tools/         # 队列排障小工具（查询 / 补投 / 回收卡住任务）
├── tests/         # 跨工作区 e2e 用例
├── docs/          # 功能、运维、设计、验收与历史归档
├── data/          # 源码运行的本地数据库与采集证据
└── .github/       # Windows / macOS 手动发布工作流
```

`shared` 提供共享领域契约；API 与 Web 通过 HTTP 通信，Web 不直接依赖 API 源码。

## 近期版本亮点

| 主题 | 版本 | 变化 |
| --- | --- | --- |
| 多市场采集 | 1.6 | 支持站点 4 → 9；按站点解析配送邮编、时区与货币；新增市场错配守卫 |
| 详情页信号 | 1.6 | 推荐位徽章、近月购、评分分布、卖家 / 库存、上架时间、Listing 资产 |
| 竞品 VOC | 1.6–1.7 | 竞品评论采集进入队列；中英双语主题归纳、我方 vs 竞品问题对照、差评与「有用」补采 |
| 采集可观测性 | 1.8–1.17 | 采集健康评分、失败原因聚合与趋势、关键词覆盖下钻、类目质量缺口、耗时趋势、缓存命中率 |
| 采集性能 | 1.6–1.19 | 详情缓存跨任务共享、热浏览器复用、ZIP 冷却、详情失败冷却与熔断、软截止时间 partial 落库 |
| 日报与信号 | 1.10–1.13、1.20 | 关键词竞争强度、类目促销密度、品牌集中度与价格带、覆盖缺口、广告位挤压与品牌集中度事件 |
| 界面与设计系统 | 1.3–1.5 | Apple 极简 + Pro 密度重排、设计令牌单一真源、色值闸门与视觉审计、全站无障碍 100 |
| 运维保障 | 1.17、1.21 | Worker 自动保留期清理、运行阈值可配置、健康评分给出可执行建议 |
| 可信与闭环 | 1.24 | 采集日期契约（历史需确认、未来拒绝）、告警处置保留、类目全量语义、队列取消/重试/真分页、预警收件箱、成员与权限管理、首启令牌与独立 Worker、上线向导、可分享导航、安全 Markdown 报告、多站点外链与键盘可访问性 |

完整变更见 [CHANGELOG.md](CHANGELOG.md)。

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [功能与架构指南](docs/feature-guide.md) | Agent 接口、SKU 经营、类目情报、组织隔离与实现结构 |
| [部署与运维指南](docs/operations-guide.md) | 构建发布、CLI、采集参数、SMTP / 飞书、备份与故障排查 |
| [当前功能清单](docs/current-features.md) | 按视图与模块列出已实现能力与版本边界（基线 1.1.0，最新变化以 CHANGELOG 为准） |
| [环境变量模板](.env.example) | 基础服务、通知、Agent 与 SP-API 配置参考 |
| [Review 检索与计量](docs/REVIEW_RETRIEVAL_AND_METERING.md) | 评论/QA 导入、混合检索、原文回跳与 Token 指标 |
| [Agent V1 验收](docs/AGENT_V1_ACCEPTANCE.md) | 运行时、工具、人工审批与桌面验收 |
| [Agent 金标评测](docs/AGENT_GOLD_EVALUATION.md) | 评测集、运行方式与质量检查 |
| [Agent OS 路线状态](docs/AGENT_OS_ROADMAP_STATUS.md) | Signal Feed、Workflow 与阶段边界 |
| [真实数据底座](docs/PRD_V0.7_REAL_DATA_FOUNDATION.md) · [真实店铺 Shadow 对账](docs/REAL_STORE_SHADOW_RECONCILIATION.md) | SP-API 目标、非目标与真实数据验收证据 |
| [架构决策](docs/adr/) · [设计参考](docs/design/README.md) | 架构选择与界面设计依据 |
| [更新日志](CHANGELOG.md) · [历史归档](docs/archive/) | 版本变化与历史过程记录 |

## 版本与更新

项目采用语义化版本，全部 `package.json` 与 `apps/web/src/constants/version.ts` 同步递增，变更按 `feat:` / `fix:` / `refactor:` / `chore:` / `docs:` / `perf:` 记录在 [CHANGELOG.md](CHANGELOG.md)。
