# 产品体验与可信性修复清单

> 来源：2026-12-06 全项目扫描。目标是修复已确认的问题，不以新增视图替代闭环。
> 状态：`[ ]` 未开始，`[~]` 进行中，`[x]` 已实现并通过对应验证。
> 2026-12-07 更新：P0/P1 的可用性与可信性问题已全部落地；剩余「产品闭环增强」中的远期项
> （定向通知、实验自动基线与真实店铺验收）需要外部资源或产品决策，单列为后续方向。

## P0：数据与操作安全

- [x] 历史日期实时采集必须显式确认，未来日期由服务端拒绝：`resolveCollectionDate()` 对历史未确认返回 409、未来/非法日期返回 400，四条采集入口统一接入；顶栏日期增加 `max=today`，前端确认文案明确「访问当前实时页面，不还原真实历史榜单」。
- [x] 同日关键词重采保留已有告警处置状态：`replaceAlertsForKeywordDate()` 在同一事务内按 `alert_type + ASIN` 继承原 `status` 后重建。
- [x] 类目「全量采集」覆盖全部启用类目：全量按钮调用 `collectAllCategories()`，与单类目采集拆成两个 action/loading。
- [x] Worker 重启不误杀同进程 API：`RUN_WORKER=true` 时走 `restartWorkerInProcess()`，不再按心跳 PID 杀进程；响应返回 `interruptedJobIds`，前端二次确认并说明会中断在途任务。
- [x] 默认部署存在可工作的 Worker 与就绪检查：Compose 增加 `amazon-monitor-worker`；生产 `WORKER_REQUIRED` 默认要求 Worker 心跳；空库生产初始化提供一次性 `AMAZON_MONITOR_SETUP_TOKEN`，初始化页可提交令牌，bootstrap 状态接口不泄露令牌。

## P1：任务与可靠性闭环

- [x] 采集任务有统一的入队、进度、完成、失败、取消、重试与后台继续语义：单目标采集超时改为「仍在后台执行」，采集中心行内支持取消（pending/processing）与重试（failed/cancelled，生成新审计行）。
- [x] 单目标轮询不被 GET 缓存拖慢：轮询使用唯一 key + `cache: "no-store"`，并在每次轮询后清理本次 key。
- [x] 通知发送失败不占用当天配额：失败不写 `last_sent_date`，按 60s/120s 有界退避、每日最多 3 次。
- [x] 导入大小限制前后端一致：仅 `/api/data-sources/:id/import` 放宽到 8 MiB，其他 JSON 端点保持 1 MiB。
- [x] 队列等待只统计已到执行时间的 pending：`oldestPendingAgeMs` 排除未来重试，新增 `retryBackoffCount` / `nextRetryAt` 并在顶栏显示「重试等待 N」。
- [x] 任务、队列、告警等列表不再无提示截断：新增 `/collectors/jobs/page`、`/alerts/page` 返回 `total` 与筛选；失败计数改用队列聚合而非当前页。

## P1：导航、权限与团队协作

- [x] 侧栏、全局搜索、路由和按钮使用同一角色能力矩阵：新增 `useVisibleTabs()` 供侧栏与全局搜索共用；利润/广告按 capability 过滤。
- [x] 只读角色不会进入无效流程：关键词/类目配置按后端 `admin|operator` 规则 gate，告警处置、通知计划、采集操作分别按 `admin|operator`、`manage_reports`、`manage_collection` 禁用并给出原因。
- [x] Web 提供成员管理：侧栏账号区「成员与权限」支持创建、角色调整、停用/启用、重置密码；停用与重置立即撤销会话；禁止把自己停用或降级、禁止移除最后一名管理员。
- [x] 会话检查/未登录/服务不可用三种状态：`authState = checking | authenticated | anonymous | unavailable`，仅 401 视为未登录，500/网络错误显示服务不可用并重试。
- [x] 视图与日期可通过 URL 分享，浏览器后退符合预期：`?view=` + `?date=` 双向同步，视图切换 `pushState`、日期切换 `replaceState`，非法日期忽略。
- [x] 首次配置提供向导：总览/关键词入口打开「监控上线向导」，检查 Worker、批量校验并添加关键词（逐行报错）、首轮入队。

## P1/P2：信息呈现与可访问性

- [x] 健康状态未知化：Worker/队列/新鲜度请求失败显示「状态未知/读取失败」与最后成功时间，不再沿用旧值冒充健康。
- [x] 新鲜度聚合不包含未配置的数据源：后端返回 `configured`，前端只聚合已配置来源，全未配置时显示「未配置」。
- [x] 预警可分诊：服务端筛选（状态/级别/类型/关键词/ASIN）+ 真实分页 + 总数，行内「案卷」跳转行动中心，状态更新按行 busy。
- [x] 报告核心正文与次要面板独立降级：`Promise.allSettled` + 逐项告警，核心报告可用时不再被归档/图表失败清空；Markdown 安全渲染（转义、目录、表格、仅允许 http(s)/锚点链接），保留源码视图。
- [x] 多站点外链使用实际 marketplace：新增 `amazonProductUrl()`（优先安全快照 URL，其次按 marketplace 构造，非法 ASIN/非 Amazon 域返回 null），类目异动与竞品洞察已接入。
- [x] 手写弹层有焦点陷阱、Escape、焦点返回：`useDialogA11y({ trapFocus: true })` 接入类目管理与关键词删除确认；抽屉保持不设陷阱以免破坏 EP popper。
- [x] 可点击行支持键盘：SKU 列表、规则目录接入 Enter/Space，表格行保留原生语义。
- [x] 表单使用稳定 label，空态区分未配置/无快照/筛选无结果：关键词表头空态与引导、关键词/类目表单改为可见 label，关键词表空态区分「尚未配置」。
- [x] Agent OS 提供可完成的 Goal 创建入口：新增「创建 Goal」对话框，调用真实 `/api/agent-os/goals`。

## 产品闭环增强

- [x] 事件转任务保留关键词、截止日与基线指标：`createTaskFromEvent()` 写入 `relatedKeyword`、`dueDate`（默认取事件复盘窗口）并把事件已有指标快照写入 `resultBeforeJson`，不编造缺失字段。
- [x] 执行与复盘界面直接呈现执行前后指标：执行弹窗提示已带入基线条数，复盘弹窗用表格展示指标前后值，缺失时明确「未记录」。
- [x] 监控优先级可驱动采集：手动全量、仅关键词与每日定时任务按 S→A→B→C 入队，队列拥塞时核心词先刷新。
- [x] 采集/SP-API 站点范围一致：店铺账号支持 9 个站点；SP-API 面板明确提示只有 US/UK/DE/JP 参与同步，其他站点走页面采集或导入。
- [ ] 通知支持分配、P0、到期与复盘驱动的定向提醒（需要新的通知类型与模板，属下一阶段）。
- [ ] 事件实验的自动基线与观察窗、真实店铺 SP-API Shadow 验收（需要外部店铺与长期运行证据）。

## 工程与发布验证

- [x] 视觉审计支持当前服务架构且失败不误报：审计服务改用独立 SQLite 入口（`scripts/audit-web-visual-server.ts`）绕过生产 PG 引导；全部视图打不开时直接失败；修正对比度取样（按直接拥有文本的节点测量）并用 `AUDIT_INJECT_CONTRAST_PROBE=1` 验证闸门仍能失败。
- [x] 前端入口包体保持预算：新增对话框改为按需加载，入口 305,890 B JS / 126,749 B CSS（预算 307,200 / 163,840）。
- [x] API、Web、scripts 类型检查通过。
- [x] 全量单测通过（api 189 文件 / 1569 用例，web 113 文件 / 564 用例，shared、agent、desktop 同轮通过）。
- [x] 闸门通过：`verify:web-tokens`、`verify:web-bundle`、`verify:db:postgres-sql`（0 error）、`verify:openapi-routes`（300 路由 / 305 操作）。
- [x] 浏览器 E2E 通过：`npm run test:browser` 5 文件 / 43 用例全绿（配置改为串行，消除并行争用导致的抖动）。`verify:db:postgres*` 需要可达 PG，本机无实例，记录为不可执行；页面级验收以 SQLite 快照的视觉审计替代。
