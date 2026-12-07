# 前端代码审查报告 — `apps/web/src/**`

- 审查范围：`apps/web/src` 全部 480 个文件（`*.ts` / `*.vue`，含已有 85 个测试文件）
- 审查维度：资源泄漏、异步竞态、错误处理、缓存一致性、列表 `:key`、键盘可达性、格式化一致性
- 结论：**未发现 P0**（没有崩溃 / 内存泄漏 / 已落库数据被写坏的问题）。发现 **7 项 P1**（其中 6 项已修 + 补回归测试，1 项只报不改），**9 项 P2**，**7 项 P3**。
- 所有改动仅限 `apps/web/src/**`，未触碰 `apps/api` / `packages/shared` / `scripts`。

## 验证结果（最终一次全量）

| 检查 | 结果 |
|------|------|
| `npm --workspace @amazon-monitor/web run test` | **92 文件 / 458 用例 全绿**（基线 85 / 436，新增 7 文件 / 22 用例） |
| `cd apps/web && npx vue-tsc --noEmit` | 通过（exit 0） |
| `npm run verify:web-tokens` | `hardcoded colours found: 0`，OK（本轮未新增任何样式/色值） |

---

## 一、P0 / P1 / P2 / P3 清单

### P0（崩溃 / 数据错乱 / 内存泄漏）— 无

ECharts 实例、`ResizeObserver`、`setInterval`、`addEventListener` 逐项核对后**全部有对应清理**（证据表见第三节），没有发现未释放的监听器或图表实例；所有写操作都是「服务端先写成功再改本地状态」，没有出现乐观更新未回滚导致的数据错乱。

### P1（明确 UX / 状态正确性 bug）

| # | 位置 | 用户可见影响 | 处理 |
|---|------|--------------|------|
| P1-1 | `stores/competitor.ts` `loadCompetitors()` | 竞品池快速切换文件夹 / 来源 / 层级筛选时，**旧响应覆盖新列表**：选中「文件夹 B」却显示文件夹 A 的竞品；更糟的是把 TTL 缓存写成「新筛选 → 旧数据」，之后 15 s 内切回该筛选仍拿到错数据 | **已修** + `stores/competitor-race.test.ts` |
| P1-2 | `stores/products.ts` `fetchProducts` / `selectProduct`、`stores/inventory.ts` `fetchPlans`、`stores/profit.ts` `fetchPlans`、`stores/listingHealth.ts` `fetchItems`、`stores/ads.ts` `fetchSummary` | 切换全局日期（或改 `query`/`level`/`status` 筛选）时两个请求重叠，**后到的旧响应覆盖新状态**：面板显示上一个日期的数据；旧请求的 `finally` 还会提前把 `loading` 关掉，骨架屏在新请求仍在飞时就消失 | **已修**（统一为 `utils/latest-response.ts` 序号守卫）+ `stores/latest-response-guards.test.ts` |
| P1-3 | `stores/category.ts` `loadCategoryDiff()` | 成功路径有 `id/date` 校验、**`catch` 路径完全没有**：连点比较周期时，先发出的请求失败后会把已经渲染成功的新 diff 清成 `null` 并弹出错误横幅 | **已修** + `stores/category-diff-race.test.ts` |
| P1-4 | `stores/category.ts` `loadCategories()` / `loadCategoryDetail()` | 类目页每次切日期是一条 **2 + 7 个请求**的串联链，完全没有过期守卫：慢链最后到达就用旧日期覆盖新日期，并且 `categoryDataDate`（报告面板读它）指向旧日期 | **已修**（列表/详情两个独立序号）+ `stores/category-load-race.test.ts` |
| P1-5 | `api-products.ts` / `api-profit.ts` / `api-inventory.ts` / `api-listing-health.ts` / `api-ads.ts` 的写方法 | `api-base.ts` 有 8 s GET 响应缓存，但这 5 个模块的写操作**不清缓存**，而对应 store 都是「保存成功 → 立即重新 GET 列表」。结果：**刚保存的设置 / 刚创建的产品在 Save 后最长 8 s 内不会出现在列表里**（读到的还是写之前的缓存快照）。复现最容易的是「打开设置弹窗 → 直接按保存」这条路径（预览 GET 与保存间隔 < 8 s） | **已修** + `api-write-cache.test.ts` |
| P1-6 | `views/../RulesView.vue` 条件编辑器（`v-for` 用 `index` 当 `:key`） | 删除中间一条触发条件后，后续行复用被删行的组件实例（`ElInput` / `ElSelect` 的内部状态、焦点、下拉展开态留在错行），编辑框内容与行数据错位一瞬 | **已修**（稳定 `id` 作 key，抽 `utils/condition-drafts.ts`）+ `utils/condition-drafts.test.ts` |
| P1-7 | `stores/reports.ts` `loadWorkspace()` | 8 个请求 `Promise.all`：**任一失败（例如次要的 `periodHistory`）→ 报告页整页错误，且 `dailyReport` / `categoryReport` / `periodInsightReport` 全部不落状态**（明明已经取到），`readinessLoading` 的 `finally` 也没有守卫 | **只报不改**（见第五节原因） |

### P2（次要 UX / 一致性问题，只报不改）

1. `composables/useAppController.ts:111-115` — `loading` 聚合**漏了 `tasksLoading` / `sopsLoading`**。影响：任务 / SOP 页加载时 topbar 刷新按钮仍可点（可重复触发 `loadAll`），状态显示「就绪」而不是「刷新中」。
2. **可点击行/单元格无键盘可达**（6 处，均为 `@click` 的 `tr/td/article`，无 `role`/`tabindex`/`keydown`，键盘用户无法选中行）：
   - `components/action-center/InsightEventList.vue:41` `<article @click="emit('select', event)">`
   - `components/categories/CategoryDiffPanel.vue:150` `<tr @click="emit('selectAsin', ...)">`
   - `components/CategoryBoardPanel.vue:202` `<tr @click="handleSelectRow" style="cursor: pointer">`
   - `components/OverviewKeywordHealthPanel.vue:35` `<tr @click="emit('select-keyword', ...)">`
   - `components/KeywordMonitorPanel.vue:109` `<td class="clickable-cell" @click>`
   - `components/CompetitorPoolTable.vue:115-119` `<tr @click="emit('open-competitor-drawer', item)">`
   另有 5 处 `drawer-backdrop` / `confirm-backdrop`（`InsightEventDrawer:124`、`CategoryHeader:115`、`ProductDetailDrawer:67`、`CategoryDailyBriefingDrawer:40`、`CompetitorDrawerPanel:114`）：遮罩点击关闭属可接受的补充交互。但**4 个自定义抽屉本身没有 dialog 语义**——`InsightEventDrawer` / `ProductDetailDrawer` / `CategoryDailyBriefingDrawer` / `CompetitorDrawerPanel` 中 `role="dialog"`、`aria-modal`、`Escape`、`keydown`、`tabindex` 的 grep 命中数均为 **0**，即没有 ESC 关闭，也没有焦点陷阱与焦点归还（`AuthModal.vue` 是唯一做全的组件）。
3. `stores/competitor.ts` `openProductActivityCalendar()`（经 `useCompetitors.ts` → `App.vue` 事件链）**请求失败无任何提示**：Vue 的事件 `emit` 不 await 返回的 promise → unhandled rejection，控制台报错、抽屉里只有空日历。
4. 金额格式化未统一走 `utils/formatters.ts` / `utils/marketplace-money.ts`，**非美国市场会显示错误的货币符号**：
   - `components/AdsView.vue:135` `$${value.toLocaleString(...)}`
   - `components/PromotionsView.vue:90` 同上
   - `components/tasks/TaskDetailDrawer.vue:94` `$${value.toFixed(2)}`
   - `components/products/ProductHealthSnapshot.vue:61,198`、`components/categories/ProductDetailDrawer.vue:49`（`-$ ${couponValue}`）
   已有正确实现：`formatMoneyForMarketplace` / `formatMoneyForMarketplace`（`utils/marketplace-money.ts`），`ProfitView` 已在用。
5. `composables/useAppController.ts` `setReportPeriod()` → `stores/reports.ts` `loadPeriodWorkspace()` **无序号守卫**：快速切换周/月，选择器与内容可能整体回退到上一个周期（单次调用内部三个字段是原子的，所以是「整体落后一个周期」而不是字段互相错配）。
6. `stores/insightEvents.ts` `setTopSummaryFilter()` / `clearTopSummaryFilters()` → `loadTopSummary(date)` **不带 signal**：连点两个筛选下拉时旧响应可能覆盖新筛选结果（筛选值与列表不匹配）。
7. `composables/useAuthGuard.ts` `handleAuthSubmit()` 自身**无 in-flight 锁**，目前完全依赖 `session.loading` 把按钮 `disabled` 住（`App.vue` 传 `:loading="session.loading"`）。逻辑上能用，但一旦 store 失败路径提前复位 `loading` 就会双提交登录 / 双创建管理员。
8. `RulesView.vue` `submitEdit()` 只校验「指标非空」；`value` 留空会被 `parseConditionValue` 解析成空字符串提交，缺客户端提示。
9. 其余写操作（tasks / sops / rules / data-sources 之外的部分）仍依赖「写后本地替换 store 状态」，若用户 8 s 内主动刷新会读到写前缓存；建议按 P1-5 的 `write()` 模式补齐（数据源模块 `stores/dataSources.ts:64` 已有自己的 `clearRequestCache(cacheKey)`）。

### P3（可选优化，只报不改）

1. `composables/useCompetitorActions.ts` 是**死代码**：全仓库只有它自己的定义，没有任何 import（`useCompetitors.ts` 直接走 `stores/competitor.ts`）。
2. `components/AppTopbar.vue:90` `closeCommandMenu()` 的 `window.setTimeout(..., 120)` 未在卸载时清理（卸载后仅写一个 ref，无泄漏面）。
3. `composables/useToast.ts:20-26` 两层 `setTimeout`（4 s + 300 ms）无清理；toast **无同文案去重**，同一错误连发会刷屏。
4. `composables/useAppViewEffects.ts:114` `resizeHandler = useDebounceFn(...)` 卸载时未 `cancel()` 待执行的防抖回调，卸载后会调用一次 `resizeKeywordChart()`（`chart?.resize()` 空转，无实际泄漏）。
5. `stores/reviewDocuments.ts:85` 导入非法 JSON 被 try/catch 兜住，但错误文案是原生英文 `SyntaxError`，提示不友好。
6. `stores/keyword.ts` `loadDetail()` 无过期守卫（`selectedKeywordId` 连点时旧详情可能覆盖新详情），当前靠 `useAppViewEffects` 的 `watch` 串行触发，实际概率低。
7. `api-base.ts:176` `request()` 的 8 s GET 缓存对**非本次修改范围内的**写接口仍不回滚（例如 `api-tasks` / `api-sops` / `api-rules`），建议统一在 `request()` 里按 method 自动失效同前缀（属行为改动，需单独立项）。

---

## 二、必查清单逐条结论

1. **资源泄漏** → 见第三节证据表。结论：ECharts / `ResizeObserver` / 定时器 / 事件监听全部有对应清理，**无 P0**；仅 P3 级「待执行 setTimeout/防抖未 cancel」3 处。
2. **异步竞态** → 见第四节证据表。结论：`useAppController` / `app-view-loader` / `insightEvents` / `reviewDocuments` / `reviewVoc` / `reviewIndexing` / `useProductPriceHistoryWindow` 已有良好的 token 或 `signal.aborted` 守卫；**缺口集中在 5 个报表类 store + 类目 store + 竞品 store + 类目 diff**，本已全部修复（P1-1 ~ P1-4）。
3. **错误处理** → 主链路的错误都会经 `loadCurrentView` 的 `catch` 落到 `viewErrorMessage` + `AppViewState` 重试面板，`main.ts` 的 `errorHandler` 兜住渲染异常；静默 `catch` 共 14 处，逐条核对后**均为刻意的次要读数兜底**（`loadFreshness` / `loadQueueStats` / `loadWorkerStatus`、`collectors.ts` 的 4 个 secondary readout、`refreshMe` / `logout`、`openAmazon` 兜底 URL 等），不掩盖主数据失败。例外：P2-3（活动日历）与 P2-7（登录锁）。**未发现「请求失败被渲染成空数据」的主链路实例**——失败会走错误面板而不是空态。
4. **缓存一致性** → 两层缓存：① `app-view-loader` 30 s TTL（`isAppViewCached` 只影响 loading 骨架，不阻止加载）；失效点只有 `useAppController.loadAll()`、`useKeywords.runCollection()`、`useCategoryIntelligenceActions.runCategoryCollection()`，其余写操作靠「写后自己重载 store」，切回 tab 时同 store 已有新数据，因此不构成脏读。② `api-base` 8 s GET 缓存 + 竞品 store 私有 15 s 缓存 → **发现 P1-5（写后不清 GET 缓存）与 P1-1（竞品私有缓存键错写）**，均已修。`clearRequestCache` 使用位置共 13 处，已逐条核对（见第四节）。
5. **提交与表单** → 所有 `ElButton :loading="saving"` 的表单按钮在加载中会被 Element Plus 自动 `disabled`，双击安全；`stores/collectors.ts` `runCollection` 有 `runPromise` 重入锁；`stores/reviewDocuments.ts` 有 `importing` / `searching` 早退；`AuthModal` 靠 `session.loading`（P2-7）。**props mutation：0 处**（grep `props.X =` / `props.X.value =` / `props.X.push` 无命中，组件一律 `emit`）。
6. **列表 `:key`** → 全部 `.vue` 的 `v-for` **均带 `:key`**（0 处缺失）；用 `index` 当 key 的共 **6 处**，其中 1 处是可编辑列表（P1-6，已修），其余 5 处为只读展示或静态骨架，`index` 作 key 无副作用：`AgentConversationWorkspace.vue:213`（结论文本）、`WorkflowRunTimeline.vue:96`（静态 3 行骨架）、`ReviewInsightPanel.vue:52`、`ReviewEvidenceWorkbench.vue:49,63`。大列表：`CategoryBoardPanel` / `CompetitorPoolTable` / `KeywordMonitorPanel` 均有分页或 `limit` 上限（≤200/页），无需虚拟化。
7. **可访问性** → `AuthModal.vue` 有完整焦点陷阱 + ESC + 焦点归还 + `role="dialog"` / `aria-modal`，是本项目的正向范例；其余 5 个抽屉缺口与 6 处可点击行 → P2-2。图片 `alt`：`formatters-media.ts` 统一走 `imgFallback`，无缺 `alt` 的报告项。颜色对比度：`npm run audit:web-visual` 需真实库快照，本轮未跑（不阻塞发布）。
8. **日期 / 时区 / 数字格式** → 业务日期统一来自全局 `date` ref（`isoDate()` 初始化）或 API 返回的 `snapshotDate`，**未发现用本地 `new Date()` 顶替业务日期的读取路径**；展示侧 `utils/formatters-time.ts`（`Asia/Shanghai` 固定时区）已在用。金额/百分比 → 见 P2-4。`parseFloat` / `Number()` 的空串处理：`ProfitView` / `InventoryView` / `AdsView` 的 `cleanNumber()` 均判 `null`/`""` 后再 `Number.isFinite` 兜底，**正确**；`CompetitorPoolFilters.vue:42,63` 同样有 `raw.trim() === "" ? null` 保护。

---

## 三、资源泄漏证据表（创建处 → 是否对应清理）

| # | 创建点 | 清理点 | 结论 |
|---|--------|--------|------|
| 1 | `components/AppTopbar.vue:50` `window.setInterval`（5 s worker 轮询） | `:57-60` `onUnmounted` → `clearInterval` | ✅ |
| 2 | `components/AppTopbar.vue:54` `window.addEventListener("keydown")` | `:59` `removeEventListener` | ✅ |
| 3 | `components/AppTopbar.vue:90` `window.setTimeout(…,120)`（关闭命令面板） | 无 | ⚠️ P3（卸载后只写 ref） |
| 4 | `components/AppSidebar.vue:61` `matchMedia.addEventListener("change")` | `:62` `onUnmounted` → `removeEventListener` | ✅ |
| 5 | `components/AuthModal.vue:111` `document.addEventListener("keydown")` | `:104-135` watch 内先 remove 再 add + `onBeforeUnmount` → remove | ✅ |
| 6 | `composables/useAppViewEffects.ts:81` `setInterval`（60 s 类目刷新） | `:93-98` `stopCategoryRefresh` ← `:120` `onUnmounted` | ✅ |
| 7 | `useAppViewEffects.ts:104/114/115/116` `visibilitychange` / `resize` / `amazon-monitor-unauthorized` 监听 | `:119-132` `onUnmounted` 逐个 remove | ✅ |
| 8 | `useAppViewEffects.ts:114` `useDebounceFn` 待执行回调 | 未 `cancel` | ⚠️ P3（空转） |
| 9 | `useAppViewEffects.ts:131` `disposeKeywordChart()` | `onUnmounted` 调用 | ✅ |
| 10 | `composables/useEchartsCharts.ts:71` `ResizeObserver` + `:37` `initChart`（4 个使用方：`ActionCenterChartGrid` / `NotificationDashboardPanel` / `ReportChartsPanel` / `ProductTrendWorkspace`） | `:46-53` `disposeCharts`（`disconnect` + 逐个 `chart.dispose()` + `clear`）← `:81` `onBeforeUnmount`；另有 `:60-67` 只 dispose 已消失的 key | ✅ |
| 11 | `components/action-center/PriceTimelineCard.vue:75/88` `initChart` + `ResizeObserver` | `:94-99` `disposeChart`（disconnect + dispose）← `:108` `onBeforeUnmount` | ✅ |
| 12 | `components/action-center/BsrTrendCard.vue:43/56` 同上 | `:65` `disposeChart` ← `:69` `onBeforeUnmount` | ✅ |
| 13 | `composables/useKeywordChart.ts:40` `initKeywordChart` | `:24` 换元素时 dispose、`:49-53` `disposeKeywordChart`（由 `useAppViewEffects:131` 调） | ✅ |
| 14 | `composables/useCompetitorTrendChart.ts:25` `initCompetitorTrendChart` | `:12` 换元素 dispose、`:34` `disposeCompetitorTrend` ← `components/CompetitorTrendPanel.vue:33-34` `useResizeObserver`(vueuse 自动) + `onBeforeUnmount` | ✅ |
| 15 | `components/collectors/CollectorHealthPanel.vue:165` `setInterval` | `:157` `stopAutoRefresh` ← `:181` `onBeforeUnmount` | ✅ |
| 16 | `components/ai-agents/DesktopAgentSettings.vue:200` `setInterval`（最多 10 次自停） | `:214-216` `onUnmounted` → `clearInterval` | ✅ |
| 17 | `composables/useStatusMessages.ts:19/30` 两个 `setTimeout` | `:41-47` `onUnmounted` → `clearTimeout` | ✅ |
| 18 | `stores/reviewIndexing.ts:37` `setTimeout`（轮询） | `:19-20` `stopTimer` + `onScopeDispose` | ✅ |
| 19 | `composables/useToast.ts:20/23` 两层 `setTimeout` | 无（模块级单例，应用生命周期常驻） | ⚠️ P3 |
| 20 | `api-base.ts:197` 超时 `setTimeout` / `:203` abort 监听 | `:246-251` `finally` → `clearTimeout` + `removeEventListener` | ✅ |
| 21 | `api-base.ts:19` `activeDownloadControllers` | `:283-285` `finally` 里 `delete` | ✅ |
| 22 | `composables/useAppController.ts:267/285` session boundary 监听 | `onUnmounted(unregisterSessionBoundary)` | ✅ |
| 23 | `useAppController.ts:436-441` `hashchange` / `popstate` | `onUnmounted` → remove | ✅ |
| 24 | `App.vue` 22 个 `defineAppView` 视图 | `defineAsyncComponent` 无监听/定时器，`utils/asyncAppView.ts` 只有 `ref`/`sessionStorage` | ✅ |

**结论：0 处真实泄漏**。唯一「创建后无对应销毁」的是 P3 的三个一次性定时器/防抖回调，它们不持有 DOM/图表引用。

---

## 四、异步竞态与缓存证据表

| # | 位置 | 守卫形态 | 判定 |
|---|------|----------|------|
| 1 | `composables/useAppController.ts:292-328` `loadCurrentView` | 每次调用 `abort()` 旧 controller + 新 controller；`finally` 用 `loadSignalController === controller` 判断后才清 `tabLoading` | ✅ 正确 |
| 2 | `composables/app-view-loader.ts:58-79` `loadAppView` | `throwIfAborted()` ×2 + session namespace 二次校验后才写缓存 | ✅ 正确 |
| 3 | `useAppViewEffects.ts` 5 个 watch / watchDebounced | 切 tab / 日期 / 筛选都走 `loadCurrentView`（含 abort），`watchDebounced` 随 scope 自动停止 | ✅ |
| 4 | `stores/insightEvents.ts` 全部 load | `signal?.aborted` 早退 + `finally` 内 `if (!signal?.aborted)` | ✅（`setTopSummaryFilter` 不带 signal → P2-6） |
| 5 | `stores/reviewDocuments.ts` / `reviewInsights.ts` / `reviewIndexing.ts` / `reviewVoc.ts` / `composables/useProductPriceHistoryWindow.ts` | 序号 token 守卫，`finally` 判断 token | ✅ 正确（本次修改以它们为模板） |
| 6 | `stores/competitor.ts:129-221` `loadCompetitors` | 修前：无守卫 + 缓存键在 await 之后按「当时的 state」写 | ❌→✅ **P1-1** |
| 7 | `stores/products.ts` / `inventory.ts` / `profit.ts` / `listingHealth.ts` / `ads.ts` 列表加载 | 修前：无任何守卫，`finally { loading = false }` 无条件 | ❌→✅ **P1-2** |
| 8 | `stores/category.ts` `loadCategoryDiff` | 修前：成功路径校验、`catch` 不校验 | ❌→✅ **P1-3** |
| 9 | `stores/category.ts` `loadCategories` / `loadCategoryDetail` | 修前：无守卫，且 await 之后才读 `selectedCategoryId` | ❌→✅ **P1-4** |
| 10 | `useAppController.ts:164-169` overview 的 4 路 `Promise.all` | 任一失败 → 关键词列表（主数据）不落状态，但外层 `catch` 会显示错误面板 | ⚠️ 可接受（P2 级，见 P1-7 同类） |
| 11 | `stores/reports.ts:39-74` `loadWorkspace` | 8 路 `Promise.all` + `finally` 无守卫 | ❌ **P1-7 只报不改** |
| 12 | `composables/useTaskWorkspace.ts:152-170` `openDetail` | `detailTask.value?.id === task.id` 三重校验（成功/失败/`finally`） | ✅ 正确 |
| 13 | `composables/useActionCenterDrawerWorkflow.ts:123-158` | 同上（`selectedEvent.value?.id === eventId`） | ✅ 正确 |
| 14 | `stores/competitor.ts` `setWatchState` / `addCategoryCompetitor` 的 `finally` | 无条件清 `watchStateUpdatingAsin` / `competitorPoolUpdatingAsin` | ⚠️ 同一行并发时提前清（行内按钮有 `disabled`，风险低）— P3 级，未修 |
| 15 | `stores/reviewVoc.ts:67` / `agentWorkspace.ts:55,127` | token 守卫 | ✅ |
| 16 | `useAppController.ts:358-375` `setReportPeriod` | 无序号/无 abort | ⚠️ **P2-5** |

**`clearRequestCache` 使用位置（13 处，逐条核对）**：`api-agent.ts:38,49,58,68`、`api-agent-os.ts:391`、`api-notifications.ts:18`、`api-promotions.ts:40`、`api-review-documents.ts:8-9`、`api-review-indexing.ts:12`、`api-review-insights.ts:8`、`stores/collectors.ts:238`、`stores/competitor.ts:103,114`、`stores/dataSources.ts:64`、`composables/useKeywords.ts:73`、`composables/useCategoryIntelligenceActions.ts:82`、`api-base.ts:83`（session 边界）。**缺口 = 本次修的 P1-5 五个模块**（products / profit / inventory / listing-health / ads）。

---

## 五、修了什么 / 没修什么

### 已修（8 个源文件 + 7 个测试文件）

| 文件 | 改动 |
|------|------|
| `utils/latest-response.ts`（新增） | `createResponseSequence()`：`begin()` / `isCurrent(token)`，「最后发出的请求赢」守卫 |
| `stores/products.ts` | `fetchProducts` / `selectProduct` 序号守卫（含 `finally` 的 loading） |
| `stores/inventory.ts` `stores/profit.ts` `stores/listingHealth.ts` `stores/ads.ts` | 列表加载序号守卫（同上） |
| `stores/competitor.ts` | 捕获请求参数 → 序号守卫 → 用捕获值写 TTL 缓存；后台 `fetchAsinWatchStates()` 只回填「自己创建的那条」缓存，不再重盖别的筛选、不再偷偷续 TTL |
| `stores/category.ts` | `loadCategories` / `loadCategoryDetail` / `loadCategoryDiff` 三个独立序号；`loadCategoryDetail` 捕获 `categoryId` 后再发 7 个请求；`loadCategoryDiff` 的 `catch` / `finally` 也纳入守卫 |
| `api-products.ts` `api-profit.ts` `api-inventory.ts` `api-listing-health.ts` `api-ads.ts` | 新增 `write<T>()` 包装：写成功后 `clearRequestCache("<自身前缀>")`（利润/库存/刊登另清 `/products`，因为详情接口在 `/products/...` 下）— 与 `api-promotions.ts:38-42` 现有写法一致 |
| `utils/condition-drafts.ts`（新增）+ `components/RulesView.vue` | 条件草稿带稳定 `id` 作 `:key`；`add/remove/fromCondition` 抽成纯函数 |

### 新增测试（7 文件 / 22 用例）

| 文件 | 覆盖 |
|------|------|
| `utils/latest-response.test.ts` | 序号语义（4） |
| `utils/condition-drafts.test.ts` | 删中间行后剩余行 id 不变、id 不复用、条件→草稿往返（4） |
| `stores/latest-response-guards.test.ts` | products / profit 的「旧响应晚到」+「旧 `finally` 提前清 loading」+「保存触发的重取不被后台旧请求覆盖」（4） |
| `stores/competitor-race.test.ts` | 旧文件夹响应不覆盖新列表 + 缓存不被写成「新筛选→旧数据」（1，已做反向验证：去掉守卫后该用例确实失败） |
| `stores/category-diff-race.test.ts` | 过期请求失败不清掉新 diff + loading 不被提前关（2） |
| `stores/category-load-race.test.ts` | 过期详情链不再发 7 个请求 / 在途 bundle 不覆盖新日期 / 过期分类列表不覆盖（3） |
| `api-write-cache.test.ts` | 创建产品、保存指标、保存利润设置后同名 GET 必须重新请求；无关键不受影响（4） |

### 未修及原因

- **P1-7（`loadWorkspace` 8 路 `Promise.all` 整页失败）**：治本要给 8 个请求分组（主数据 vs 次要读数）并定义「哪些失败可以降级为空」的产品语义；这属于行为/契约改动，按「禁止大范围重构、不确定就只报告」的约定留待单独评审。当前行为至少是**显式错误面板 + 重试**，不会把失败伪装成空数据。
- **P2 / P3 全部**：按任务约定「P2/P3 只报不改」。其中 P2-1（`loading` 聚合漏两项）与 P2-4（货币符号）都是 1-2 行即可修，建议下一轮批量处理时一起做。
- **`useCompetitorActions.ts`**：lead 正在改该文件，且它与 `stores/competitor.ts` 功能重叠——本报告只指出它是死代码，未删除、未修改。
