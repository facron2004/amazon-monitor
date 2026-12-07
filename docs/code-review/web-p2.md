# 前端 P2 批次（C1–C8）推进报告

- 批次：P2 / 前端（task-10）
- 基线：`docs/code-review/web.md`（92 文件 / 458 用例，全绿）与 `docs/CODE_REVIEW_2026-12-05.md` §3
- 改动范围：仅 `apps/web/src/**`（含新增测试）+ 本文件。**未触碰** `apps/api/**`、`packages/shared/**`、`scripts/**`、`AGENTS.md`、`CLAUDE.md`、`package.json`；未 revert / checkout / stash / commit。
- 硬约束遵守情况：零 `any`；未新增任何硬编码色值或样式规则（`verify:web-tokens` 仍为 0）；所有样式仍只用既有 `var(--apple-*)` / 原语类。

## 验证结果

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 前端单测 | `npm --workspace @amazon-monitor/web run test` | **102 文件 / 510 用例全绿**（基线 92 / 458，新增 **10 文件 / 52 用例**） |
| 前端类型检查 | `cd apps/web && npx vue-tsc --noEmit` | **exit 0** |
| 色值闸门 | `npm run verify:web-tokens` | `hardcoded colours found: 0`，OK |
| 模板编译（附加） | `cd apps/web && npx vite build` | **exit 0**（仅原有 chunk 体积告警；`dist/` 被 .gitignore 忽略） |

> 说明：`@vue/test-utils` / `jsdom` **在当前工作区未安装**（`node_modules` 与任何 `package.json` 均无），而 `package.json` 属本轮禁改范围。因此组件级可访问性测试沿用仓库既有模式（见 `components/global-feedback-a11y.test.ts`）：**把判定逻辑抽成无 DOM 依赖的纯函数做行为断言** + **对 `.vue` 模板做接线断言**（`role`/`aria-*`/`tabindex`/`@keydown` 是否真的挂上）。纯函数就是组件运行时调用同一份代码，不是"复述源码"。

---

## C1（一致性）`loading` 聚合漏 `tasksLoading` / `sopsLoading` —— 已修

### 改了什么

- 新增 `apps/web/src/composables/useViewLoading.ts`：按 `TabKey` 建 `Record<TabKey, Ref<boolean>>` 的每视图 loading 位 + 全局 `collecting`，`loading = collecting || 任一视图在加载`，并暴露 `reset()`。
- `apps/web/src/composables/useAppController.ts`：删掉 22 个手写 `xxxLoading` ref 与 `loadingMap`，改用 `useViewLoading()`（`views` / `loading` / `collecting` / `reset`）；`activeViewLoading = viewLoading[activeTab]`；session boundary 与 `loadCurrentView` 里的「逐个清空」改为 `resetViewLoading()`。
- 顺带消灭漂移根因：聚合不再是一条手写 `a || b || …`，而是从同一张表推导；`Record<TabKey, …>` 是穷尽类型，**以后新增 tab 不补 loading 位会直接类型检查失败**。

### 测试（`composables/useViewLoading.test.ts`，5 用例）

- `reports loading while the Tasks view is loading` —— 任务加载中 `loading === true`（本条就是 C1 的回归断言）
- `reports loading while the SOP library is loading`
- `covers every tab in the navigation` —— `views` 的键与 `tabs` 完全一致
- `includes the global collection flag`
- `resets every flag at once`

### 取舍（重要：这是**用户可见行为变化**）

选择「并入聚合 + 同时用于 topbar 状态文字与全局禁用」，而不是「只驱动状态文字」。理由：

1. **一致性**：另外 20 个视图（promotions / rules / data-sources / alerts / reports / notifications …）本来就是「加载中 → topbar 刷新与采集按钮禁用」。只给 tasks/sops 开例外，会制造新的不一致。
2. **不会被卡住**：任务页与 SOP 页**各自有页内刷新**（`components/TasksView.vue:27` → `TaskWorkspaceHeader @refresh`；`components/SopsView.vue:164-167` 的刷新按钮），页内刷新不写 `viewLoading.*`，因此不受全局禁用影响。用户永远有一条可用的刷新路径。
3. **语义正确**：topbar 刷新按钮的动作是 `loadAll()`（全量 `loadCurrentView(true)`），在**已有全局加载在飞**时再触发一次毫无收益（`loadCurrentView` 本来就会 abort 前一次）。
4. **窗口很小且可预测**：`loadCurrentView` 只把**当前 tab** 的位设真，且仅在 `force` 或视图缓存过期（30 s TTL）时才设真；缓存命中切换 tab 不会出现禁用。

**行为变化（需在发布说明里写一句）**：进入任务 / SOP 页首次加载（或 topbar 强制刷新）期间，topbar 的「刷新」「开始采集」按钮会进入 disabled，右上角状态显示「刷新中」而不是「就绪」；加载结束即恢复。

---

## C2（错误处理）活动日历失败静默 —— 已修

### 改了什么

- 先确认调用链：`useCompetitorActions.ts` **是死代码**（见 C8），真实链路是
  `components/CompetitorsView` → `@open-product-activity-calendar`（`App.vue:230`）→ `composables/useCompetitors.ts:37` → `stores/competitor.ts#openProductActivityCalendar`。
- `stores/competitor.ts#openProductActivityCalendar`：加 `try/catch`，失败走**既有错误通道** `setError(toErrorMessage(error))`（与 `toggleKeyCompetitor` / `setWatchState` 同一个通道：`errorMessage` + 一条 danger toast，不重复弹）；`setError` 改为**必填参数**，靠类型强制调用方提供错误处理，避免再次静默。
- `composables/useCompetitors.ts`：把 `options.setError` 透传进去。
- 抽屉仍会打开（`selectedCompetitorAsin` 先赋值），只是日历为空 + 一条明确报错。

### 测试（`stores/competitor-activity-calendar.test.ts`，2 用例）

- `reports a failed timeline request through the store error channel` —— 断言 `resolves`（不再 unhandled rejection）、`setError` 恰好一次且带原始 message、`selectedCompetitorAsin` 已设置、日历为 `null`
- `stores the calendar and stays quiet on success` —— 参数（`id` / `{date, limitDays:30}`）与成功态不变

### 未改理由 / 取舍

- 未改 `useCompetitorActions.ts`（死代码，C8 只报不改）。
- 观察到的一个小问题未动（超出本项范围）：切换竞品时 `productActivityCalendar` 未先清空，可能短暂显示上一个竞品日历。建议下轮在赋值前 `= null`（属视觉行为变化，单独验收）。

---

## C3（竞态）`setReportPeriod` / `setTopSummaryFilter` 无序号守卫 —— 已修

复用上一轮的 `utils/latest-response.ts#createResponseSequence`（未改动该文件）。

### C3-a 报告周期（`setReportPeriod`）

- 新增 `apps/web/src/composables/useReportPeriodSwitch.ts`：持有 `reportPeriod` ref + 序号。**只有最新一次切换**可以清 loading、可以报错；旧请求的 `finally` 不再提前关 loading，旧请求失败也不再在新区间上弹错误面板。
- `apps/web/src/stores/reports.ts#loadPeriodWorkspace`：模块级 `periodWorkspaceSequence`，**只有最新响应可以写** `periodInsightReport / periodArchive / periodHistory / periodHistoryTotal`（四个字段原子写入，旧响应一到就是"整块面板退回上一个周期"）。
- `useAppController` 改为从该 composable 取 `reportPeriod` / `setReportPeriod`（原内联实现删除）。

测试：
- `composables/useReportPeriodSwitch.test.ts`（5）：`keeps the loading flag on until the newest switch settles`、`drops the error of a superseded switch`、`reports an error from the current switch`、`moves the selector without loading when the reports tab is not open`、`ignores a switch to the period that is already selected`
- `stores/reports-period-race.test.ts`（1）：`drops a superseded period response`（旧响应晚到后四个字段全部仍是新周期）

### C3-b 顶部摘要筛选（`setTopSummaryFilter` / `clearTopSummaryFilters`）

- `apps/web/src/stores/insightEvents.ts#loadTopSummary`：模块级 `topSummarySequence`；`signal?.aborted || !isCurrent(token)` 时既不写 `topSummary / topSummaryDate / topSummaryFilterOptions`，也不写 `error`，`finally` 也只在 token 最新时才清 `topSummaryLoading`（保留原有 `signal.aborted` 早退，两条守卫互补）。

测试：`stores/insight-events-top-summary-race.test.ts`（5）：`lets only the newest filter's response paint the list`、`does not let a superseded request clear the loading flag early`、`ignores an error raised by a superseded filter request`、`reports an error from the current filter request`、`clearing filters also only applies the newest response`

**反向验证（已做）**：临时把 `loadTopSummary` 里的三处 `topSummarySequence.isCurrent(token)` 判断去掉后单跑该文件，5 条里 **4 条失败**（"旧响应覆盖列表 / 旧 finally 提前关 loading / 旧错误覆盖新状态 / clear 后仍被旧响应覆盖"），恢复守卫后全绿——证明这些用例确实由守卫驱动，而不是恒真断言。

### 取舍

- 序号放在 store + composable 两层（周期场景），因为「写 state」和「关 loading」分属两层；`topSummary` 两项都在 store，一层即可。
- 没有改成 `AbortSignal`：`setTopSummaryFilter` 的调用方（`OverviewTopActionsPanel` 的下拉）不持有 signal 生命周期，序号守卫改动面最小且与 P1-2 落地方式一致。

---

## C4（重复提交）`useAuthGuard` 无自带 in-flight 锁 —— 已修

### 改了什么

- `apps/web/src/composables/useAuthGuard.ts`：新增 `submitting`（`ref<boolean>`）。`handleAuthSubmit()` 首行 `if (submitting.value) return;`，请求期间置真、`finally` 复位；空账号密码的早退**不占锁**。
- `useAppController` 以 `authSubmitting` 暴露，`App.vue` 的 `AuthModal :loading` 改为 `session.loading || authSubmitting` —— 即使 store 的 `loading` 提前复位，按钮也不会解锁。

### 测试（`composables/useAuthGuard.test.ts`，4 用例）

- `issues a single login request for concurrent submits` —— 并发两次只发 1 个请求、`submitting` 为真、成功后 `reloadCurrentView` 只跑一次且清空密码
- `locks bootstrap-admin creation the same way` —— 注册模式同样只发一次，失败后释放锁
- `releases the lock after the request settles`
- `does not start a request without credentials and never holds the lock`

### 取舍

- 锁放在 composable 而不是 store：它守的是"表单提交"这个动作，与 store 的 `loading`（也被 `refreshMe` 等复用）解耦；删掉 `session.loading` 依赖会让 store 语义更干净，但那属行为改动，本轮保留两者并存（`loading` 仍负责按钮文案/禁用，锁负责请求唯一性）。

---

## C5（可访问性）抽屉 dialog 语义 + 可点击行键盘可达 —— 已修

### 抽屉（4 个）

新增 `apps/web/src/composables/useDialogA11y.ts`（`useDialogA11y` + 可测纯函数 `createFocusScope` / `handleDialogEscape` / `isEscapeKey`），并接入：

| 组件 | `aria-label` | open 条件 | onClose |
| --- | --- | --- | --- |
| `components/action-center/InsightEventDrawer.vue` | 洞察事件详情 | `props.event !== null` | `emit("close")` |
| `components/categories/ProductDetailDrawer.vue` | 商品详情 | `props.asin && snapshot` | `emit("close")` |
| `components/CategoryDailyBriefingDrawer.vue` | 类目每日简报 | `drawer !== null` | `closeDrawer()` |
| `components/CompetitorDrawerPanel.vue` | 竞品详情 | `selectedCompetitor !== null` | `emit("close-competitor-drawer")` |

每个 `<aside>` 加 `role="dialog"` + `aria-modal="true"` + `aria-label` + `tabindex="-1"` + `ref`；点击遮罩 / 关闭按钮的行为完全不变。

行为：
- **Escape 关闭**：`document` 级 `keydown`（bubble 阶段）→ `handleDialogEscape`；`defaultPrevented` 时让路，避免和已有处理器重复关闭。
- **焦点**：打开时记录 `document.activeElement`，`nextTick` 后把焦点移到 `tabindex="-1"` 的抽屉容器（`preventScroll: true`，不带动背景滚动）；关闭时归还给触发元素；**触发元素已被重渲染掉（`isConnected === false`）或本来没有焦点时回退到 `document.body`**（`restoreTarget()` 可断言，已在报告与本文件写明）。
- **刻意不做焦点陷阱**：4 个抽屉都是长表单/长列表，且内部有 Element Plus 弹层（`ElSelect` 的 popper 渲染到 `body`）；不完整的 trap 会把焦点锁在弹层外。评审指出的缺口是"无法用键盘关闭 + 无 dialog 语义"，Escape + 焦点归还已覆盖；trap 需要独立的组件级方案，建议另立项（并在那时引入 `@vue/test-utils` + jsdom 做真焦点测试）。

### 可点击行（6 处）

新增 `apps/web/src/utils/interactive-row.ts`（`isRowActivationKey` / `activateRowOnKey`：Enter 与 Space 触发、Space `preventDefault` 防滚动、忽略长按 repeat 与带修饰键的组合），全部接到与 `@click` **完全相同**的处理函数：

| 文件 | 元素 | 处理 |
| --- | --- | --- |
| `components/action-center/InsightEventList.vue` | `<article>` | `role="button"` + `tabindex="0"` + `@keydown` |
| `components/categories/CategoryDiffPanel.vue` | `<tr>` | `tabindex="0"` + `@keydown`（**不改 role**） |
| `components/CategoryBoardPanel.vue` | `<tr>` | 同上 |
| `components/OverviewKeywordHealthPanel.vue` | `<tr>` | 同上 |
| `components/KeywordMonitorPanel.vue` | `<td>` | 同上（**不改 role**） |
| `components/CompetitorPoolTable.vue` | `<tr>` | 同上 |

取舍：`<tr>` / `<td>` **只加 `tabindex` 与 `@keydown`，不加 `role="button"`**。在 `tr` 上覆盖 role 会破坏表格语义（行/列导航、表头关联全部失效），屏幕阅读器会把它当"表格里的按钮"而不是"可操作的表格行"。`<article>` 不是在表格里，加 `role="button"` 不会破坏任何结构语义，且能让 AT 直接播报为可操作元素。鼠标行为与既有 `cursor: pointer` 样式均未改动。

### 测试

`components/dialog-and-row-a11y.test.ts`（22 用例）：

- 抽屉行为（纯逻辑）：`closes on Escape`、`accepts the legacy Esc key name`、`leaves every other key alone`、`does not double-close when another handler already consumed the key`、`moves focus into the drawer and hands it back to the trigger`、`falls back to <body> when the trigger was re-rendered away`、`falls back to <body> when nothing was focused before opening`、`clears the captured trigger after handing focus back once`
- 抽屉接线（4 个文件各 1）：`… is a labelled, modal, Escape-aware dialog`
- 行激活（纯逻辑）：`activates on Enter`、`activates on Space and prevents the page scroll`、`accepts the legacy Spacebar key name`、`ignores non-activation keys, held-down keys and shortcuts`
- 行接线（5 个表格文件各 1）：`… keeps table semantics and adds keyboard activation`（并断言**没有** `role="button"`）
- `the event card is a real button role`

---

## C6（货币）金额硬编码 `$` —— 部分修、其余只报

先查了数据是否真的带站点/币种（`packages/shared/src/types-*.ts` + `apps/web/src/utils/marketplace-money.ts`），**只改数据里确实带 `marketplace` 的两处**：

| 位置 | 处理 | 依据 |
| --- | --- | --- |
| `components/PromotionsView.vue:89-91`（活动价 / 预算） | **已改**：`money(value, plan.marketplace)` → `formatMoneyForMarketplace` | `PromotionPlanView.marketplace`（`packages/shared/src/types-promotions.ts:39,77`）存在，且同组件第 150 行已在展示 `plan.marketplace` |
| `components/categories/ProductDetailDrawer.vue:49`（Coupon `-$ {value}`） | **已改**：`-${formatMoneyForMarketplace(item.couponValue, item.marketplace)}` | `BestsellerRankSnapshot.marketplace`（`types-category.ts`）存在 |

只报不改（需要后端补字段或属签名改动）：

| 位置 | 未改理由 |
| --- | --- |
| `components/AdsView.vue:133-136` | `AdDailyMetric`（`packages/shared/src/types-ads.ts:12-37`）**没有 marketplace / currency 字段**；spend/sales 的币种不可知，猜 `$` 只会换一种错。需要后端在 `AdDailyMetric`/`AdsWorkflowSummary` 上补 `marketplace` 或 `currency`，前端再改 `formatMoney`。 |
| `components/tasks/TaskDetailDrawer.vue:93-95` | 展示的是 `InsightEvent.evidence.priceBefore/priceAfter`；`InsightEvent`（`packages/shared/src/insight-events.ts:232-257`）**无 marketplace/currency**，`evidence` 里也没有。需要后端补。 |
| `utils/actionCenterBrandPlaybook.ts:152`、`utils/actionCenterEvidenceDeltas.ts:229,239`、`utils/actionCenterImpactSnapshot.ts:210,220`、`utils/actionCenterPriceTimeline.ts:231-232`、`utils/formatters-numbers.ts:2` | 同属洞察事件证据价格（无币种字段）。`formatters-numbers.formatMoney` 是公共兜底函数，调用方（如 `utils/categoryDailyBriefing.ts:109` 的 `formatPriceDelta`）也没有币种参数——改成按站点格式化需要改函数签名 + 调用点，属独立改动。 |
| `components/ai-agents/AgentRuntimeMetrics.vue:29,57`、`components/ai-agents/ReviewIndexingPanel.vue:48` | 字段名即 `estimatedCostUsd` / `embeddingEstimatedCostUsd`（LLM 成本，计量单位就是美元），`$` 正确，不需要改。 |
| `components/products/ProductHealthSnapshot.vue:61,198` | 评审报告的这条记述**与现状不符**：该文件没有 `$` 硬编码（61 行是 `minimumSafePrice.toFixed(2)`，198 行是 `item.latestPrice?.toFixed(2)`，都是**裸数字**）。其中 198 行确实丢了单位，而 `operations.competitors` 是 `CompetitorPoolItem`（带 `marketplace`），建议下轮改 `formatMoneyForMarketplace`——但这会改变显示（`12.99` → `$12.99`），本轮按"不引入视觉变化"未动。 |

---

## C7（清理）`setTimeout` / 防抖未清理 —— 已修（行为不变）

| 位置 | 改动 |
| --- | --- |
| `components/AppTopbar.vue` | `closeCommandMenu()` 的 120 ms 关闭定时器句柄存 ref（`commandCloseTimer`），重复调用先 `clearTimeout`，`onUnmounted` 时清理——卸载后不再写 ref。 |
| `composables/useToast.ts` | 每条 toast 的 4 s fade / 300 ms remove 定时器按 id 记入 `toastTimers` Map；新增导出 `clearToasts()`（清定时器 + 清列表），并在 `useToast()` 检测到 `getCurrentScope()` 时 `onScopeDispose(clearToasts)`。`main.ts` 的渲染错误路径在 scope 外调用，不受影响。 |
| `composables/useAppViewEffects.ts` | `@vueuse/core` 14 的 `useDebounceFn` **不返回 `cancel`**（`UseDebounceFnReturn = PromisifyFn`，无句柄），因此改用新增的 `utils/debounced-callback.ts#createDebouncedCallback`（同样 120 ms 防抖，但保留 timeout id）。`onUnmounted` 里用同一引用 `removeEventListener` 并 `cancel()` 未执行的调用，顺带修了「用 `useDebounceFn` 包装后的函数引用做 removeEventListener」这一隐患。 |

测试：

- `utils/debounced-callback.test.ts`（3）：`coalesces rapid calls into one`、`drops a pending call on cancel`、`can be scheduled again after it fired`
- `composables/useToast.test.ts`（3）：`fades the toast out and then removes it`、`drops pending timers when the owning scope is disposed`、`keeps working outside a component scope (render-error path)`
- `components/lifecycle-timer-cleanup.test.ts`（2）：`clears the deferred command-menu close on topbar unmount`、`cancels the pending resize debounce when the view effects unmount`

说明：这些都是"卸载后不再有机会执行"，正常使用路径（含 toast 4 s 消失、resize 120 ms 防抖）行为完全不变。

---

## C8（只报不改）`useCompetitorActions.ts` 是死代码

**不改、不删**（删除属产品/架构决策，且本轮禁改范围不含此判断）。证据（全仓排除 `node_modules` / `dist`）：

```
$ # apps/ packages/ scripts/ 下所有 *.ts/*.vue/*.mts/*.mjs
=== useCompetitorActions 全仓引用 ===
apps\web\src\composables\useCompetitorActions.ts:7: interface UseCompetitorActionsOptions {
apps\web\src\composables\useCompetitorActions.ts:19: export function useCompetitorActions(options: UseCompetitorActionsOptions) {
```

即：**只有它自己的定义，零 import**。真实链路：

```
apps\web\src\App.vue:104            openProductActivityCalendar,          ← 来自 useAppController → useCompetitors
apps\web\src\App.vue:230            @open-product-activity-calendar="openProductActivityCalendar"
apps\web\src\composables\useCompetitors.ts:37-38
                                    store.openProductActivityCalendar(item, options.date.value, options.setError);
apps\web\src\stores\competitor.ts:278  async openProductActivityCalendar(...)
```

与 `stores/competitor.ts` 功能重叠（`loadCompetitors` / `toggleKeyCompetitor` / `openAmazon` 等一一对应），且其内部实现已落后于 store（`limitDays: 90` vs store 的 `30`、`openAmazon` 走另一套 `fetch` 回退）。**建议 lead 决策：删除，或明确接线并删除 store 里的重复实现（二选一，不要双份）。**

---

## 用户可见行为变化汇总

1. **（C1）** 任务 / SOP 页首次加载或强制刷新期间，topbar「刷新」「开始采集」按钮 disabled、状态显示「刷新中」（与其余 20 个视图一致；页内刷新按钮不受影响）。
2. **（C2）** 活动日历请求失败时**会弹一条错误提示**（danger toast + 顶部错误条），抽屉仍打开、日历为空。此前是静默失败（仅控制台报 unhandled rejection）。
3. **（C3）** 快速连点周期 / 筛选时不再出现"面板退回上一个周期 / 列表与筛选值不匹配"，loading 也不会提前消失（修复类，无新增交互）。
4. **（C4）** 登录 / 初始化管理员按钮在请求期间**整段**保持 loading（包含登录成功后的首屏加载），双击不会重复提交。
5. **（C5）** 4 个抽屉：可按 Escape 关闭，打开时焦点进入抽屉、关闭后回到原触发元素；屏幕阅读器播报为对话框。6 处可点击行/卡片：可 Tab 聚焦，Enter/Space 触发与点击相同的动作。鼠标行为与样式不变。
6. **（C6）** 活动排期（活动价/预算）与类目商品抽屉的 Coupon 金额改为按站点币种显示（US 站点外观不变）。
7. **（C7）** 无用户可见变化。

## 改动文件清单

**新增源码（5）**

- `apps/web/src/composables/useViewLoading.ts`
- `apps/web/src/composables/useReportPeriodSwitch.ts`
- `apps/web/src/composables/useDialogA11y.ts`
- `apps/web/src/utils/interactive-row.ts`
- `apps/web/src/utils/debounced-callback.ts`

**修改源码（21）**

- `App.vue`、`components/AppTopbar.vue`、`components/CategoryBoardPanel.vue`、`components/CategoryDailyBriefingDrawer.vue`、`components/CompetitorDrawerPanel.vue`、`components/CompetitorPoolTable.vue`、`components/KeywordMonitorPanel.vue`、`components/OverviewKeywordHealthPanel.vue`、`components/PromotionsView.vue`、`components/action-center/InsightEventDrawer.vue`、`components/action-center/InsightEventList.vue`、`components/categories/CategoryDiffPanel.vue`、`components/categories/ProductDetailDrawer.vue`
- `composables/useAppController.ts`、`composables/useAppViewEffects.ts`、`composables/useAuthGuard.ts`、`composables/useCompetitors.ts`、`composables/useToast.ts`
- `stores/competitor.ts`、`stores/insightEvents.ts`、`stores/reports.ts`

**新增测试（10 文件 / 52 用例）**

- `composables/useViewLoading.test.ts`（5）、`composables/useReportPeriodSwitch.test.ts`（5）、`composables/useAuthGuard.test.ts`（4）、`composables/useToast.test.ts`（3）
- `stores/competitor-activity-calendar.test.ts`（2）、`stores/reports-period-race.test.ts`（1）、`stores/insight-events-top-summary-race.test.ts`（5）
- `components/dialog-and-row-a11y.test.ts`（22）、`components/lifecycle-timer-cleanup.test.ts`（2）
- `utils/debounced-callback.test.ts`（3）

## 风险与建议

1. **C1 的禁用窗口**：任务/SOP 页加载期间 topbar 全量刷新被禁用。若产品认为"任何页面都不该禁全局刷新"，改法只需一行——把 `AppTopbar` 的 `:disabled="loading"` 换成 `:disabled="activeViewLoading"`（但会让 20 个既有视图的语义一起变），建议按现状先验收。
2. **C5 焦点行为**：抽屉打开会主动把焦点移入（`preventScroll`）。若设计不希望自动移动焦点，`useDialogA11y` 里删掉 `scope.enter(...)` 一行即可（Escape 与焦点归还仍生效）。
3. **C5 未做焦点陷阱**：`aria-modal="true"` 语义上要求背景 inert，目前只做到 Escape + 焦点归还；键盘仍可 Tab 出抽屉。补 trap 需要真 DOM 测试（`@vue/test-utils` + jsdom 未安装，属依赖变更，需要 lead 批）。
4. **C6 后端补字段**：`AdDailyMetric` 与 `InsightEvent`（或其 `evidence`）补 `marketplace` / `currency` 后，`AdsView`、`TaskDetailDrawer` 与 4 个 `actionCenter*` 工具函数可按站点格式化；顺带 `ProductHealthSnapshot:198` 的裸金额与 `categoryDailyBriefing.formatPriceDelta` 的签名可以一起收口。
5. **C8 决策**：`useCompetitorActions.ts` 建议删除或接线（不要保留双份实现），本轮未动。
6. **文档漂移**：`CLAUDE.md` / `AGENTS.md` 里"8 个 per-tab loading ref + 计算属性 loading 聚合"的描述已与实现不符（现为按 `TabKey` 的 `useViewLoading`，22 个位 + `collecting`）。本轮禁改这两个文件，建议 lead 同步一句。
7. **测试环境限制**：本轮无法新增组件挂载级测试（缺 `@vue/test-utils`/`jsdom`，且 `package.json` 禁改）。所有 C5 行为都由「组件运行时调用的纯函数 + 模板接线断言」覆盖；引入挂载测试需要一个独立的基础设施任务。
