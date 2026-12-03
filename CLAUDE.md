# CLAUDE.md — Amazon 关键词竞品监控系统

## 项目概览

Node 22.12+ / Vue 3 / Express 4 / Playwright / SQLite 的 monorepo 项目。用于监控 Amazon 关键词搜索排名和类目 BSR 榜单。

## 常用命令

```bash
npm run dev              # 启动开发环境（API :4000 + Web :5188）
npm run dev:api          # 仅 API
npm run dev:web          # 仅 Web
npm run build            # 构建生产版本（shared → api → web）
npm run test             # 全量测试（vitest run）
npm run collect          # CLI 采集全部
npm run collect:keyword  # CLI 仅关键词采集
npm run collect:category # CLI 仅类目采集
npm run worker           # 启动 worker 处理队列任务
npm run audit:web-visual # 前端视觉审计（表格溢出 + 按钮文字对比度 + 密度预算，只读库快照）
npm run verify:web-tokens # 硬编码色值闸门（禁止新增绕过设计令牌的色值）
```

## 技术约束

- **Node.js >= 22.12.0**：使用内置 `node:sqlite`，不支持低版本
- **Express 4.x**：不要升级到 5（静态文件兼容性问题）
- **node:sqlite 不支持嵌套 BEGIN/COMMIT**：项目用 SAVEPOINT 实现嵌套安全（见 `apps/api/src/store/sql-utils.ts` 的 `withTransaction`）
- **SQLite OFFSET 需要 LIMIT**：当 limit 未提供但有 offset 时，使用 `LIMIT -1 OFFSET n`

## 架构要点

### 后端（apps/api）

- **Store 模块化**：`store/types.ts` 定义 10 个子接口（MonitorStore、CategorySnapshotStore、BsrStore、WorkerStore 等），Store 通过继承组合
- **Store 实现按领域拆分**：`store/` 目录下每个文件负责一个领域（`bsr-store.ts`、`category-snapshot-store.ts`、`operational-store.ts`、`worker-store.ts` 等）
- **SQL 工具**：`store/sql-utils.ts` 提供 `buildWhere`、`whereEq`、`whereLte`、`whereGte`、`clampLimit`、`clampOffset`、`withTransaction`
- **分页**：所有 list API 支持 `limit`（上界 1000）和 `offset` 参数
- **Schema 版本追踪**：`SCHEMA_VERSION` 常量 + `getSchemaVersion`/`setSchemaVersion`，迁移通过 `runStoreMigrationOnce` 按 key 追踪
- **采集流程**：`pipeline.ts`（关键词）和 `category-pipeline.ts`（类目），写入操作包裹在 `store.runInTransaction()` 中
- **Worker 队列**：`queue-store.ts` 实现 claim/retry/fail 状态机；支持 `AbortController` 超时取消；任务类型 `keyword` / `category` / `data_source_sync` / `review_voc`
- **Review VOC 采集**（`review-voc-pipeline.ts` + `amazon/review-collector.ts`）：从 Amazon product-reviews 页采集自营产品最近评论，写入 `own_product_reviews`（复用既有 VOC 视图）；风控层包括：进程级 `ReviewRequestPacer`（最小间隔 + 抖动）、逐产品新鲜度 TTL 跳过（`own_product_review_sync` 表）、封锁后逐产品冷却 + 连续封锁熔断（`resetReviewCollectionCircuitBreaker`）、封锁错误不重试直接上抛；评论日期解析支持 en/de/fr/es/it/ja 多市场格式，解析不出日期的评论跳过不入库
- **类目数据质量**：按期望条数、去重 ASIN 与排名覆盖判定 `ok` / `partial` / `empty`，partial 数据仍保存并记录 `BsrSnapshotQuality`
- **Amazon URL 安全**：`packages/shared/src/amazon-url.ts` 提供统一域名白名单校验（`isAllowedAmazonHost` / `assertAmazonUrl`），防止 SSRF

### 前端（apps/web）

- **Pinia Stores**：`stores/` 下有 category、keyword、competitor、alert、dashboard、insightEvents 等 store，组件通过 `storeToRefs` 直接消费
- **Composables**：`composables/` 下组织业务逻辑（`useAppController`、`useKeywords`、`useCategoryIntelligence`、`useCategoryDailyBriefing` 等）
- **Loading 状态拆分**：8 个 per-tab loading ref + 1 个 `collecting` ref + 计算属性 `loading` 聚合

### 设计系统与密度（apps/web）

- **令牌唯一真源**：`apps/web/src/styles/tokens.css`，在 `main.ts` **最先**加载。其他样式文件**不得**再声明 `:root` 自定义属性；旧的 `--ops-*` / `--ops3-*` / `--workspace-*` / `--bg-*` / `--text-*` / `--color-*` 家族全部在 tokens.css 里映射一次
- **皮肤层**：`styles/apple-theme.css` **最后**加载，负责外壳、共享原语、Element Plus 覆盖；`styles/base.css` 只放裸元素原语
- **密度尺度**：表格行高 `--density-row-h: 28px`（带图行 44px）、单元格 `6px 10px`、面板 `12px 14px`、页面 `14px 16px`、按钮 26px、输入框 28px、圆角只留 4 级（6/8/10/12）
- **密度原语类**：`.ap-page` / `.ap-toolbar` / `.ap-kpi-strip` / `.ap-panel` / `.ap-table` / `.ap-cell--num` / `.ap-cell--stack` / `.ap-pill` / `.ap-empty`
- **Element Plus**：不替换组件库，只调 `--el-*` 变量 + `html .el-*` 覆盖层（EP 样式按需注入，晚于皮肤层，必须用 `html` 前缀提特异性）
- **焦点环归属（单环原则）**：焦点环只能有一层。按钮 / 链接用全局 `:focus-visible` 的 2px outline；表单域自带光环（`base.css` 的 `input:focus` 柔光环、EP 的 `.el-input__wrapper.is-focus` / `.el-select__wrapper.is-focused`），因此全局 outline 必须在 `input/select/textarea` 上被豁免，EP 内层 `.el-input__inner` / `.el-select__input` 的 `input:focus` 光环也要清掉 —— 否则聚焦态会变成"双层蓝框"
- **自动填充底色**：Chrome 会给已保存凭据的输入框刷一层浅蓝底色（`autofill` UA 样式），在透明输入框上看起来像"多了一层框"。用 `input:-webkit-autofill` 的 `-webkit-box-shadow: 0 0 0 1000px <表面色> inset` 覆盖（inset 绘制在 background 之上），并用 `-webkit-text-fill-color` 锁定文字色；登录表单在 `auth.css` 里按聚焦态分别取 `--apple-canvas-sunken` / `#ffffff`
- **异步视图加载**：视图用 `defineAppView`（`apps/web/src/utils/asyncAppView.ts`，内部 `defineAsyncComponent`）按需加载。三层保障：① 视图 chunk 未就绪时渲染 `AppViewSkeleton.vue` 骨架（`loadingComponent`），内容区不会空白 —— 骨架只看 API 时，数据一到骨架就撤、chunk 还没到就是纯空白，开发期冷编译一个视图要 100–650ms；② `useAppController.loadCurrentView` 并行调用 `preloadAppView()`（`composables/app-view-modules.ts`），把 chunk 和数据一起拉；③ 失败面板由**每视图独立**的重试策略驱动 —— 第一次失败给面板内重试，第二次失败撤掉重试改走整页刷新。开发服务器 HMR / 依赖重优化会让模块 URL 失效，重试同一个 URL 永远救不回来；因此 chunk 导入失败（`Failed to fetch dynamically imported module` 等）会**自动整页重载一次**（闸门按视图存 sessionStorage、限 60 秒，防重载循环），非导入类错误才留在面板里重试
- **全局渲染错误**：`main.ts` 的 `app.config.errorHandler` 统一记录并弹错误提示 —— Vue 的 render/setup 异常只会卸载出错子树，不接管就只剩空白面板 + 控制台日志
- **禁用**：`td` / `th` 上不要设 `overflow: hidden`（会裁掉 EP tooltip），改用 `text-overflow: ellipsis`
- **闸门**：`npm run verify:web-tokens` 拦截新增硬编码色值；`npm run audit:web-visual` 校验表格溢出 / 对比度 / 密度预算

### 前端（apps/web）

- **Pinia Stores**：`stores/` 下有 category、keyword、competitor、alert、dashboard 等 store，组件通过 `storeToRefs` 直接消费
- **Composables**：`composables/` 下组织业务逻辑（`useAppController`、`useKeywords`、`useCategoryIntelligence` 等）
- **Loading 状态拆分**：8 个 per-tab loading ref + 1 个 `collecting` ref + 计算属性 `loading` 聚合
- **视图缓存**：`app-view-loader.ts` 实现 30 秒 TTL 缓存，避免重复请求
- **Watch 防抖**：`useAppViewEffects.ts` 使用 `@vueuse/core` 的 `watchDebounced`（200-300ms）
- **组件按需加载**：所有 View 组件经 `defineAppView` 包裹（骨架屏 + 每视图重试 + chunk 预载）
- **ECharts 按需引入**：配合 manual chunks 优化构建体积

### 共享包（packages/shared）

- 依赖方向严格单向：shared ← api/web，不反向
- 18+ 测试文件覆盖从单元到集成
- `amazon-url.ts`：Amazon 域名白名单校验（`isAllowedAmazonHost` / `assertAmazonUrl`），供前后端统一使用

## 测试

```bash
npx vitest run                                    # 全量
npx vitest run apps/api/src/amazon/retry.test.ts  # 单文件
npx vitest run --silent                           # 静默模式
```

当前：五个工作区共 301 个测试文件、1927 个测试用例（`npm run test:unit` 按 workspace 串行执行）；另有 3 个 Playwright 浏览器用例由 `npm run test:browser` 覆盖。

## 编码约定

- 零 `any` 类型（前端已达成）
- SQL 全部参数化查询，无拼接
- 采集失败自动截图保存到 `data/collector-screenshots/`
- 缓存键包含版本号和日期，解析器升级后自动失效
- 路由注册顺序：固定路径（如 `/collect/run`）在参数路径（如 `/:id`）之前

## 重要文件索引

| 文件 | 用途 |
|------|------|
| `apps/api/src/store/types.ts` | Store 接口定义（10+ 子接口） |
| `apps/api/src/store/sql-utils.ts` | SQL 工具函数 |
| `apps/api/src/store/db.ts` | 数据库初始化 + Schema 迁移 |
| `apps/api/src/store/migration-utils.ts` | 迁移工具 + 版本追踪 |
| `apps/api/src/pipeline.ts` | 关键词采集流程 |
| `apps/api/src/category-pipeline.ts` | 类目采集流程（含数据质量分级） |
| `apps/api/src/amazon/page-guards.ts` | CAPTCHA/封锁检测 |
| `apps/api/src/amazon/retry.ts` | 重试策略判断 |
| `apps/api/src/amazon/parsers/parser-utils.ts` | 价格/货币/评分解析（多市场） |
| `apps/api/src/worker.ts` | Worker 队列处理（含 AbortController 超时取消） |
| `apps/api/src/routes/validation.ts` | Zod 校验 + Amazon URL 安全校验 |
| `packages/shared/src/amazon-url.ts` | Amazon 域名白名单 / SSRF 防护 |
| `apps/web/src/composables/useAppController.ts` | 前端主控制器 |
| `apps/web/src/composables/app-view-loader.ts` | 视图加载 + TTL 缓存 |
| `apps/web/src/stores/category.ts` | 类目 Pinia store |
| `apps/web/src/constants/version.ts` | 版本号单一来源 |
| `AUDIT_REPORT.md` | 46 项审计报告（全部已修复，已归档到 `docs/archive/process-docs/`） |
