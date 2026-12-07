# Code Review D — 安全与采集 / 服务层

- 日期：2026-12-05
- 审查人：review-security
- 对应任务：task-7「Code Review D — 安全与采集（SSRF/凭据/文件路径/注入/浏览器与队列健壮性）」
- 审查范围（只改这些）：`packages/shared/src/**`、`apps/api/src/amazon/**`、`apps/api/src/services/**`、`apps/api/src/notifications/**`、`apps/api/src/collectors/**`、`pipeline.ts`、`category-pipeline.ts`、`competitor-voc-pipeline.ts`、`review-voc-pipeline.ts`、`worker.ts`、`notifier.ts`、`cli.ts`、`scheduler.ts`、`db-backup*.ts` 与新增测试
- 环境口径：服务端 Store 已是 **PostgreSQL 16+（同步 shim，每条语句一次 worker 往返）**，SQLite 只用于 Electron 桌面路径。这一变化直接影响 §7 的判定（heartbeat 里的 DB 调用会真的网络失败）。
- 纪律：未 revert / checkout / stash / commit；未改 `store/**`、`routes/**`、`web/**`；未启动 Playwright 浏览器、未发起真实外网请求；单测全部用 mock / 内存 store 验证。

---

## 0. 结论摘要（P0/P1/P2/P3）

**P0：无。** 未发现 RCE、可绕过的主机白名单、明文凭据泄漏、或可远程触发的数据损坏。

**P1（2 项，均已修 + 回归测试先红后绿）**

| # | 位置 | 问题 | 影响 | 状态 |
|---|------|------|------|------|
| 1 | `apps/api/src/worker.ts:221` `writeHeartbeat` | 租约续期 `store.renewJobLeases(...)` 在 `setInterval` 回调里，且**不在** try/catch 内（同函数里 `recordWorkerHeartbeat` 有） | PG 同步 shim 下一次连接抖动 / 连接池耗尽就抛出 → ① `setInterval` 内抛错 = 未捕获异常，**worker 进程被杀**；② 启动时那次 `writeHeartbeat()` 在 lane 循环的 try/finally 之前，抛错会让 `startWorker` reject 而 `activeWorker` 已置位 → API 正常起来但**没有任何 lane 领任务，队列静默停摆**（只有一行 error 日志） | ✅ 已修 |
| 2 | `apps/api/src/amazon/urls.ts:25` `buildBestSellerPageUrl` | 类目导航 URL 只在 route 层 `assertAmazonUrl` 校验，**构造/交给 Playwright 的地方不校验** | `categoryUrl` 是这个采集器里唯一来自存储行的 URL。任何绕过 route 的写入路径（agent tool、数据导入、恢复备份、手改行、更早版本遗留数据）都能让采集浏览器加载任意 origin —— 云元数据 `169.254.169.254`、内网 `http://127.0.0.1:4000`、任意外域（SSRF 落点 + 出网） | ✅ 已修（sink 侧加 Amazon 导航守卫） |

**P2（6 项，只报不改）**

1. **通知 webhook 密钥二次落库**：Feishu webhook 完整 URL（含 `hook token`）作为 `NotificationSchedule.target` 存入 `notification_schedules`，`notifier.ts:logNotificationResult` 又原样写进 `notification_send_logs.target`；任何能读该 org 发送日志的用户都能拿到 webhook 密钥（可向群里发任意消息）。建议：发送日志里对 target 做掩蔽（`https://open.feishu.cn/open-apis/bot/v2/hook/****`），或只存 `channel + 主机 + 尾 4 位`。（改 `routes/**`/`store/**` 不在我的范围 → 交 lead 协调）
2. **无 `trust proxy` + 限速按 socket IP**：`server.ts:116-146` 配了 `apiLimiter`(200/min)、`loginLimiter`(10/15min)、`bootstrapLimiter`(5/15min)，但没有 `app.set("trust proxy", …)`。部署在反向代理后时所有请求的 `req.ip` 都是代理地址 → 全站共用一个桶：**10 次登录失败即全站登录锁定（DoS）**，登录审计里的 IP 也会记错。
3. **代理池耗尽后静默直连**：`amazon/proxy-pool.ts:56` `getProxy()` 在所有静态代理达到 `maxFailures` 且无动态代理时返回 `null`，`browser.ts` 于是**不带代理**启动浏览器 —— 服务端真实出口 IP 直接暴露给 Amazon，与该功能的风控目的相反，且日志只有 `reportFailure` 时的一行 warn。建议显式策略（拒绝启动该 job / 上报健康检查）。
4. **Markdown 报告未转义采集标题**：`packages/shared/src/markdown-reports.ts:renderChangeList` 等直接插值 `change.title` / `signal.content`（Amazon 标题由竞品/卖家可改）→ 可注入 `](http://…)`、`#`、表格竖线，产生伪链接与结构破坏。Web 端不渲染 Markdown（只下载 / 转 PDF），所以不是 XSS；**未改**：转义会改变报告文本契约（历史报告 diff、快照测试、下游解析），属产品决策。
5. **单个事务过大（PG 下）**：`pipeline.ts` / `category-pipeline.ts` 的写事务是同步 SQL 且语句较多（关键词路径 10+ 条，含批量聚合与删除），PG 每条语句一次往返 → 事务持有时间随数据量线性增长，采集并发时会与队列/心跳争锁。与安全无关，但会放大 P1-1 的触发概率（连接/锁等待更容易抛）。
6. **父子/进程角色不清导致的重复上报**：`startWorker` 与 `index.ts`（`RUN_WORKER=true`）都会拉起 worker 逻辑；单进程内 `startWorker` 有 `activeWorker` 守卫，但**多进程/桌面+服务端混跑**时每个进程都会起 reaper + heartbeat，日志里会出现多份 "Recovered N expired lease(s)"。当前靠 DB 租约保证不双跑，属可接受设计，建议在文档里写明部署拓扑。

**P3（8 项，只报不改，见 §11）**：截图文件名 `date` 未净化（纵深）、`captureScreenshot` 截图失败仍返回路径、备份 CLI `--output` 可写任意路径、`express.json` 1MB 与 Excel 5MB 上限不一致、Feishu `fetch` 无超时、`marketplace-fidelity` 不识别 `m.` 前缀、scrypt 参数偏低、`DATA_SOURCE_CREDENTIALS_KEY` 无 keyring 轮换。

---

## 1. SSRF / URL 白名单（重点 1）

### 1.1 实现现状

`packages/shared/src/amazon-url.ts` 现在有三层，语义各不相同（**这是有意为之**）：

| 函数 | 用途 | 允许集合 |
|------|------|----------|
| `isAllowedAmazonHost` / `assertAmazonUrl` | **用户输入闸门**（route 层） | 严格精确白名单：9 个市场 × `www.`，共 18 个 host |
| `isAmazonOwnedHost` / `assertAmazonNavigationUrl`（本次新增） | **采集器导航 sink**（最后一道防线） | 显式列出的 22 个 Amazon storefront 域名 + `www.`/`m.`/`smile.` 前缀 |
| `normalizeAmazonMarketplaceHost` | marketplace 字段归一化 | 同上严格白名单（`US`/`UK`/`GB`/… 代码映射进来） |

为什么 sink 侧不复用严格白名单：`smile.amazon.com`、`m.amazon.com`、`amazon.in`、`amazon.com.mx` 这些是真实存在但不允许用户配置的 host；历史数据或导入数据里出现时，用严格白名单会让本来能跑完的采集直接硬失败。为什么 sink 侧不用 `amazon\.[a-z]{2,4}(\.[a-z]{2})?` 这种正则：它同时匹配 `amazon.com.net`、`amazon.com.io` 这类**第三方可注册**的"可注册域名"，属于把 SSRF 守卫写成绕过点 —— 所以改成显式域名清单。

### 1.2 攻击输入表（`assertAmazonUrl`，用户输入闸门）

实测（`packages/shared/src/amazon-url.test.ts` 固定为回归用例；`hostname` 列为 WHATWG URL 解析后的真实值）：

| 攻击者输入 | 解析后 hostname | 结论 | 说明 |
|---|---|---|---|
| `https://amazon.com.evil.tld/` | `amazon.com.evil.tld` | **拦截** | 白名单是精确匹配，不是后缀匹配 |
| `https://www.amazon.com.evil.tld/` | `www.amazon.com.evil.tld` | **拦截** | 同上 |
| `https://amazon.co.uk.evil.tld/` | `amazon.co.uk.evil.tld` | **拦截** | 同上 |
| `https://evilamazon.com/` | `evilamazon.com` | **拦截** | 前后缀拼接无效 |
| `https://AMAZON.COM/` | `amazon.com` | 放行 ✅ | 大小写由 URL 解析器归一，属正确输入 |
| `https://WwW.AmAzOn.Co.Uk/` | `www.amazon.co.uk` | 放行 ✅ | 同上 |
| `https://amazon.com./` | `amazon.com.` | **拦截** | 尾部点是绝对 FQDN，DNS 上等价 `amazon.com`；这里偏严格但方向安全（sink 层放行，见 1.4） |
| `https://amazon.com@evil.tld/` | `evil.tld` | **拦截** | userinfo 之后的才是 host |
| `https://user:pass@www.amazon.com/` | `www.amazon.com` | 放行 | 合法 host；URL 里的 userinfo 不入日志（见 §2） |
| `http://amazon.com:8080/` | `amazon.com` | 放行 ⚠️ | **残留**：端口不校验。host 固定为 Amazon，无法指向内网，故不构成 SSRF；记录为设计取舍 |
| `javascript:alert(document.domain)` | —（`javascript:`） | **拦截** | 协议白名单 `http/https` |
| `file:///C:/Windows/win.ini` | —（`file:`） | **拦截** | 同上 |
| `data:text/html,<script>…` | —（`data:`） | **拦截** | 同上 |
| `ftp://www.amazon.com/` | —（`ftp:`） | **拦截** | 同上 |
| `https://аmazon.com/`（西里尔 `а`） | `xn--mazon-3ve.com` | **拦截** | IDN 同形字被 punycode 化后不在白名单 |
| `https://www.amazon.co.uk/gp/bestsellers` | `www.amazon.co.uk` | 放行 ✅ | 真实市场 |
| `https://smile.amazon.com/` | `smile.amazon.com` | **拦截**（route 层）/ 放行（sink 层） | 两层策略不同，见 1.4 |
| `https://m.amazon.com/` | `m.amazon.com` | **拦截**（route）/ 放行（sink） | 同上 |
| `https://amazon.in/` | `amazon.in` | **拦截**（route）/ 放行（sink） | 未支持市场不允许配置，但历史数据仍可采集 |
| `http://127.0.0.1:4000/api/health` | `127.0.0.1` | **拦截** | 回环 |
| `http://169.254.169.254/latest/meta-data/` | `169.254.169.254` | **拦截** | 云元数据 |
| `http://[::1]/` | `[::1]` | **拦截** | IPv6 回环 |
| `https://www.amazon.com/   `（尾部空白） | `www.amazon.com` | 放行 ✅ | 解析器剥离首尾空白，属等价输入而非绕过 |
| `https://www.amazon.com/\t/bestsellers` | `www.amazon.com` | 放行 ✅ | Tab 在解析阶段被剥离 |
| `https://www.amazon.com\u0000.evil.tld/` | — `Invalid URL` | **拦截** | NUL 使 URL 不可解析 |
| `https://www.amazon.com#@evil.tld` | `www.amazon.com` | 放行 ✅ | fragment 不参与 host |
| `https://www.amazon.com\@evil.tld/` | `www.amazon.com` | 放行 ✅ | 反斜杠被当路径分隔符，host 仍是 Amazon |
| `https://amazon.com%2Eevil.tld/` | `amazon.com.evil.tld` | **拦截** | 百分号编码在 host 里被解码后仍不匹配 |
| `https://xn--mazon-3ve.com/` | `xn--mazon-3ve.com` | **拦截** | 直接给的 punycode 也不匹配 |

**结论：严格闸门无绕过面。** 唯一"放行"的非严格点（端口）不能改变 host，不构成 SSRF。

`normalizeAmazonMarketplaceHost` 的边界（额外核对）：`amazon.com.evil.tld` → 归一为 `www.amazon.com.evil.tld` → 抛 400；`amazon.com@evil.tld`、`amazon.com:8080`、`amazon.com\@evil.tld` 全部抛 400；`AMAZON.CO.UK` / `amazon.co.uk/path` / `https://…` 正常归一。未发现可穿过它的输入。

### 1.3 所有 URL 构造 / 导航点核对表

| 位置 | URL 来源 | 本次 review 前的校验 | 结论 |
|------|----------|----------------------|------|
| `routes/validation.ts:33`（categoryUrl 的 zod schema） | 用户输入 | `assertAmazonUrl` 严格白名单 ✅ | 保持 |
| `routes/competitors.ts:165`（productUrl） | 用户输入 | `isAllowedAmazonHost` ✅ | 保持（routes 组范围） |
| `store/validation.ts:46`（`validateCategoryInput`） | 任意写入路径 | 原先只 `new URL()` 能解析；**Store 组已按本 review 建议接入 `assertAmazonNavigationUrl`** ✅ | 已覆盖 |
| `store/competitor-store.ts:77`（marketplace） | 用户输入 | `isAmazonOwnedHost \|\| isAllowedAmazonMarketplace` ✅ | 已覆盖 |
| `amazon/urls.ts:4` `buildSearchUrl` | `keyword.marketplace` | `normalizeMarketplaceHost`（严格白名单）+ `searchParams` 编码 ✅ | 保持 |
| `amazon/urls.ts:25` `buildBestSellerPageUrl` | 存储行 `category.categoryUrl` | **无** ❌ → 本次加 `assertAmazonNavigationUrl` | **P1-2 已修** |
| `amazon/urls.ts:44` `buildReviewPageUrl` | `marketplace` + `asin` | host 走 `normalizeMarketplaceHost` ✅；`asin` 原先直接拼进 path → 本次改为 `encodeURIComponent` 单段 | 已加固 |
| `amazon/search-collector.ts:98,277,286` `page.goto` | 上面构造的 Amazon URL | 构造点已校验 | 保持 |
| `amazon/bestseller-collector.ts:83` `page.goto` | `buildBestSellerPageUrl` | 同上（修复后） | 保持 |
| `amazon/review-collector.ts:176` `page.goto` | `buildReviewPageUrl` | 同上 | 保持 |
| `amazon/detail-collector-page.ts:43` `openDetailPage(productUrl)` | 从 Amazon 页面抓到的卡片 `href`（**非用户输入**） | 无 host 校验 | **P2 建议**：可复用同一 guard；本次未改，避免影响采集（Sponsored 卡片偶有跨站 302 链接，硬失败会丢数据） |
| `notifications/senders.ts:239` `fetch(schedule.target)` | 用户输入的 webhook | `https:` + host ∈ {`open.feishu.cn`,`open.larksuite.com`} ✅（`open.feishu.cn.evil.tld` / `…@evil.tld` 均被拒） | 保持 |
| `amazon/proxy-pool.ts:69` `fetch(proxyApiUrl)` | `AMAZON_COLLECT_PROXY_API` | 运维环境变量（非用户输入） | 保持 |
| `services/review-embedding-provider.ts` / `reports/period-insight-ai-summary.ts` | env `*_BASE_URL` | 已有校验（baseUrl 携带 `?api_key=` 会被拒），测试覆盖 | 保持 |
| `services/sp-api-client.ts:118` 报告文档下载 | Amazon 返回的 URL | 必须 `https:` ✅ | 保持 |
| 浏览器重定向跟随 | `page.goto` 自动跟随 | 后置校验 `assertMarketplaceFidelity`（strict 拒绝非 Amazon / 异市场）✅ | 见 §6 P3（不识别 `m.`） |

### 1.4 修复：采集器导航 sink 守卫（P1-2）

`packages/shared/src/amazon-url.ts` 新增：

```ts
const AMAZON_STOREFRONT_HOSTS = new Set([
  "amazon.com","amazon.ca","amazon.com.mx","amazon.com.br","amazon.co.uk",
  "amazon.de","amazon.fr","amazon.it","amazon.es","amazon.nl","amazon.se",
  "amazon.pl","amazon.be","amazon.com.tr","amazon.co.jp","amazon.in",
  "amazon.ae","amazon.sa","amazon.eg","amazon.sg","amazon.com.au","amazon.cn"
]);
const AMAZON_STOREFRONT_PREFIXES = ["www.", "m.", "smile."];
export function isAmazonOwnedHost(hostname: string): boolean { … }
export function assertAmazonNavigationUrl(input: string, label = "url"): void {
  // 1) 必须能被 URL 解析  2) 协议 ∈ {http, https}  3) host ∈ 上面的集合（含 m./smile./www. 前缀）
}
```

`apps/api/src/amazon/urls.ts:26` 在 `buildBestSellerPageUrl` 第一行调用它；错误只回显 host（不回显整条 URL，避免把 userinfo/token 带进任务日志），`statusCode: 400` 与现有错误契约一致。

**"真实采集路径仍可用"的回归证据**（`apps/api/src/amazon/urls.test.ts`，29 用例）：

| 域名 | `isAmazonOwnedHost` | `buildBestSellerPageUrl` |
|---|---|---|
| amazon.com / .ca / .co.uk / .de / .fr / .it / .es / .co.jp / .com.au（9 个已支持市场，含 `www.`） | ✅ | ✅ 生成 `…?pg=2` |
| amazon.com.mx / .com.br / .com.tr / .nl / .se / .pl / .be / .in / .ae / .sa / .eg / .sg / .cn | ✅ | ✅ |
| `m.amazon.com` / `smile.amazon.com` | ✅ | ✅ |
| `…/ap/signin?openid…`（登录跳转落点） | ✅ | ✅ |
| `amazon.com.evil.tld` / `amazon.com.net` / `amazon.co.net` / `amazon.com.io` | ❌ | 抛 400 |
| `evil.tld` / `127.0.0.1` / `169.254.169.254` / `localhost` / `[::1]` | ❌ | 抛 400 |
| `javascript:` / `file:` / `data:` / `ftp:` | ❌ | 抛 400 |
| `relative/bestsellers`（非绝对 URL） | — | 抛 400 |

对应 `packages/shared` 用例：22 个 storefront × 前缀矩阵全部放行，`amazon.com.evil.tld`、`amazon.com.net`、`amazon.co.net`、`amazon.com.io`、`www.m.amazon.com`、`sub.www.amazon.com`、punycode、回环、元数据地址全部拒绝。

### 1.5 取舍（必须知晓）

- **sink 守卫比 route 闸门宽**：`amazon.in` / `m.amazon.com` 这类 hos 仍然可以进入采集浏览器。取舍：宁可让历史/导入数据继续可采集，也不让它们硬失败；它们都指向 Amazon，不构成 SSRF。
- **路线闸门没有放宽**：`assertAmazonUrl` 与 `isAllowedAmazonHost` 一行未改（除新增函数），所以"用户能不能配置新市场"这个产品口径不变。
- **重定向**：守卫只管导航前的主机；浏览器跟随 302 后的落点由 `assertMarketplaceFidelity` 兜（`strict` 模式下异市场/非 Amazon 直接报错）。中间跳转不可见（Playwright 无逐跳回调），已记录为残留。
- **端口未校验**（`http://amazon.com:8080` 放行）：如需彻底收紧可加"只允许 80/443/缺省"，但会与部分代理/镜像部署冲突，故本次只记录。

---

## 2. 凭据与密钥（重点 2）

| 面 | 结论 | 证据 |
|---|---|---|
| SP-API 凭据存储 | ✅ 加密存储，AES-256-GCM，12B 随机 IV，AAD 绑定 `sp-api-credentials:v1:{orgId}:{dataSourceId}`（跨租户/跨数据源调包会解密失败），key 必须 32B base64，错误信息不回显 key | `services/sp-api-credentials.ts:19-76` |
| SP-API 凭据读取 | ✅ 只在 runner 内解密到内存；LWA access token 仅进程内缓存，refresh token 不进 cache key；错误统一 `SpApiConnectorError` 静态文案 | `services/sp-api-sync-runner.ts:115-134`、`services/sp-api-lwa-client.ts` |
| SP-API 响应体回显 | ✅ `responseError()` 只按 status 分类，不拼接响应 body（避免 Amazon 回显 token）；文档下载强制 https | `services/sp-api-client.ts:271-300` |
| 凭据进日志 / 任务日志 / 审计 | ✅ 全 scope `console.*` 扫描 + `/api/data-sources` 契约测试：响应不含 `lwaClientSecret`/`lwaRefreshToken`，openapi 标 `writeOnly` | `openapi-route-contract.test.ts:42`、`routes/data-sources.test.ts` |
| SMTP | ✅ 代理 URL 掩蔽 userinfo（`maskProxy`）；EAUTH/连接失败文案不含密码；错误文案会进发送日志，但只含主机/端口/模式/代理掩码 | `notifications/senders.ts:200-224` |
| Feishu webhook | ⚠️ 主机白名单 ✅；**webhook token 二次落库到发送日志**（P2-1） | `notifications/senders.ts:230-239`、`notifier.ts:logNotificationResult` |
| `DESKTOP_SETUP_TOKEN` | ✅ 只经 `index.ts:140` 传入；比较用 `timingSafeEqual` + 长度预检；仅回环来源可 bootstrap；Set-Cookie `HttpOnly; SameSite=Strict`，成功后立刻清 setup cookie；错误文案不区分"缺失/错误"到 token 内容 | `routes/auth.ts:60-100, 113-127` |
| env 装载 | ✅ `ALLOWED_ENV_KEYS` 白名单，只装载列出键且**不覆盖**已有值；`.env` 搜索路径不回显文件内容 | `notifications/env.ts` |
| 日志里的 env | ✅ 未发现任何 `console.*(process.env.…)`；worker/pipeline 只打 keyword / asin / marketplace / job id | 全 scope grep |
| key 轮换 | ⚠️ P3：`keyVersion` 只写不读，`DATA_SOURCE_CREDENTIALS_KEY` 直接换会导致历史密文全部解不开（无 keyring） | `sp-api-credentials.ts:29` |

## 3. 认证材料（`store/identity-store.ts` 只读，结论交 lead）

- 会话 token：16B 随机 id + 32B base64url secret，DB 只存 `sha256(token)`；`findSessionByToken` 用哈希查、校验 `revoked_at` 与 `expires_at`；`revokeSession` 软删除、`purgeExpiredSessions` 清理。✅ **未发现需要修的问题**。
- 密码：`scrypt$N$r$p$salt$hash`（N=16384, r=8, p=1, 16B salt, 64B hash），`timingSafeEqual` 比对，algo 入库可轮换。✅ 参数属 Node 默认；**P3**：OWASP 现建议 scrypt N ≥ 2^17（或 argon2id），提高需评估登录延迟/内存（属 Store 组）。
- 登录限速：`loginLimiter` 10 次/15min、`bootstrapLimiter` 5 次/15min（生产），开发/测试放大。⚠️ **P2-2**（缺 `trust proxy`，见 §0）。
- CSRF：会话 cookie `SameSite=Lax`，所有写操作走 JSON body（非表单），未发现 GET 触发状态变更的端点。P3 备注：无独立 CSRF token。

## 4. 文件系统安全（重点 3）

| 面 | 结论 |
|---|---|
| 采集截图文件名 | `page-guards.ts:306 safeFilename` 把 keyword/category/asin 非字母数字压成 `-` 并截断 48 字符 ✅；目录固定 `data/collector-screenshots`（`join(process.cwd(), …)`），`mkdirSync(recursive)` ✅。**P3**：`date` 段未净化（当前所有调用方的 date 都来自 `z.string().regex(/^\d{4}-\d{2}-\d{2}$/)` 的 route/worker job，无法注入 `../`）；建议在 `captureScreenshot` 里对整段 filename 再做一次 `[^A-Za-z0-9._-] → _` 净化，防未来新调用方 |
| 截图清理 | `collectors/screenshot-retention.ts` 只对 `readdir()` 返回值 `join`（readdir 结果不含分隔符），`stat` + `mtime` 判定后 `unlink`，目录不存在按"无需清理"处理 ✅ |
| 数据库备份 | `db-backup-cli.ts` `--output` 走 `resolve()`（绝对路径）；`--keep` 校验正整数；`verify` 只读 ✅。**P3**：没有把输出限制在 `data/backups/` 下，`--output .env` 也能覆盖（运维 CLI，风险自担） |
| 临时文件 | `db-backup-drill-cli.ts` 用 `mkdtempSync` + `finally rmSync` ✅；其余 scope 内无临时文件写入 |
| 导入限制 | `competitor-csv-import.ts` 1000 行上限 + 表头必填/去重；`data-source-tabular-import.ts` 5MB workbook + 行数上限 + 表头校验 ✅。**P3**：`server.ts:116` `express.json({limit:"1mb"})` < 5MB，>1MB 的 Excel 在 body 解析阶段就 413，5MB 分支实际不可达 |
| 上传类型 | 仅 `text/csv` / `application/csv` 与 base64 xlsx，没有落盘可执行文件 ✅ |

## 5. 注入（重点 4）

| 面 | 结论 |
|---|---|
| CSV 公式注入 | ✅ `services/task-execution-export.ts:csvCell`：`/^[=+\-@\t\r]/` 前缀 `'` + 每格双引号包裹（这是全仓唯一 CSV 生成点，`grep` 确认） |
| Excel 公式注入 | ✅ `reports/excel-workbook.ts` 字符串一律 `t="inlineStr"` + XML 转义；只有显式 `FormulaCell` 才写 `<f>`，而 FormulaCell 仅来自 `imagePreviewCell`（http(s) 白名单 + 公式串转义）。采集标题无法变成公式。（该文件不属我范围，仅核对） |
| 通知 HTML | ✅ `notifications/intelligence-brief-renderer.ts` 全量 `escapeHtml`/`escapeAttribute`；`reports/insight-report.ts` 的 `buildInsightHtmlSections` 同样转义。**P3**：只做 HTML 转义、不限制 scheme，`renderInlineLink(event.productUrl)` 若入库值含 `javascript:` 会生成 `javascript:` 链接（现代邮件客户端会剥离；建议加 http(s) 白名单） |
| Markdown 报告 | ⚠️ **P2-4**：采集标题/信号文本直接插值，可注入 Markdown 链接/标题/表格分隔（不是 XSS，Web 端不渲染 Markdown） |
| 原型污染 | ✅ `express.json` 之后全部走 zod；导入侧 `csv-parse` 的 `__proto__` 表头只影响单条记录原型，不污染 `Object.prototype`；scope 内未发现 `Object.assign(target, req.body)` 之类合并 |
| SQL 注入 | ✅ store 全部参数化（本 review 未改 SQL；scope 内无字符串拼 SQL） |

## 6. 采集健壮性（重点 5）

| 面 | 结论 |
|---|---|
| browser/context/page 必 close | ✅ search/bestseller：`finally { closeAmazonContext(context); lease.release() }`；review：`withReviewBrowser` 的 finally；detail：`runDetailPageWorkers` 的 `finally` 关闭所有 lane tab，`readPage` 自身 finally 关 tab；`createAmazonContext` 的 catch 分支关闭半成品 context；abort 监听器在 `context.once("close")` 时移除，不泄漏 |
| AbortSignal 真能中断 | ✅ 每个页面/每次导航前 `throwIfAborted`；abort 时主动关闭 context → 正在 await 的 Playwright 调用立刻 reject；`abortableDelay`/`abortableWait` 会随 abort reject；`runJobWithTimeout` 用 `Promise.race` + AbortController 双保险，且 losing promise 的 rejection 被吞掉（无 unhandled rejection） |
| 重试上限 | ✅ search 1–10（默认 3）、category 1–10（2）、review 1–10（2）、detail 1–20（2）+ 冷却；所有 `intEnv` 都有 min/max 夹紧，`AMAZON_COLLECT_PROXY_MAX_FAILURES` 1–20 |
| 并发上限 | ✅ detail 1–10、keyword 1–10、review 1–5、worker 1–10；`runLimitedConcurrency` 取 `max(1, floor(c))` |
| 时间预算 | ✅ `deadline.ts` 软截止 + `boundedTimeoutMs`（导航超时按剩余预算夹紧，下限 2s）；缓存有上限（`detailCacheMaxItems`，LRU 驱逐） |
| 代理池 | ⚠️ **P2-3**：全部失败后静默直连 |
| 失败截图 | ⚠️ **P3**：`captureScreenshot` 在 `page.screenshot().catch(() => undefined)` 之后无条件返回路径 → 截图失败时错误消息里的 "Screenshot: <path>" 指向不存在的文件（诊断误导） |
| 市场漂移 | ✅ `assertMarketplaceFidelity` 在每次列表页/详情/评论导航后校验落点主机，`strict` 拒绝异市场数据。**P3**：`amazonSiteSuffix` 只剥 `www.`/`smile.`，不剥 `m.`，若 Amazon 真把桌面 UA 跳到 `m.amazon.com`，会被误判为"geo-redirect"而失败（未改：属行为放宽，需实测样本） |

## 7. 队列 / 调度（重点 6）

- **claim**：`BEGIN IMMEDIATE` + 条件 UPDATE，`lease_owner`/`lease_token` 唯一；`claimNextJob` 只读 `pending` + `next_attempt_at` 到期 ✅
- **续约**：`renewJobLeases` 批量 `UPDATE … RETURNING id, lease_token`，**不轮换 token**；worker 用 `renewed.get(id) !== active.job.leaseToken` 判断"我的租约是否没了" —— 语义正确（若哪天改成轮换 token，这里必须同步更新 `active.job.leaseToken`，否则每个 heartbeat 都会自杀式 abort，已写在注释里）✅
- **complete / fail**：都带 `status='processing' AND lease_owner=? AND lease_token=? AND lease_expires_at > now` 条件 → 丢租约后不会误写别人家的行 ✅
- **reaper**：只回收过期租约；`startWorker` 启动时同时回收"无租约的历史 processing 行" ✅
- **P1-1（已修）**：见 §0 与 §9
- **cron**：`createExclusiveCronRunner` 进程内 `running` 锁 + `noOverlap: true` + `execution:missed/overlap/failed` 三个事件都进日志；job 异常被 catch 并 `logger.error`（不是静默吞掉）✅。**P3**：runner 无超时；Feishu `fetch` 无 timeout，一次挂起的发送会让后续每分钟的 notification cron 都被 skip（有 warn 日志，可观测）

## 8. 一致性与失败语义

- pipeline 写事务闭包是**同步** SQL（`store.runInTransaction(() => {...})`），内部只有 DB 读写与 Markdown 字符串拼接，**没有网络调用** ✅
- 部分失败语义：关键词 `pages < crawlPages` → 仍保存并写 `errorMessage`（partial note）；BSR `ratio < ok` → `dataQuality="partial"`、`syncStatus="partial"`，与写入一致 ✅
- 长事务：见 P2-5（PG 往返放大）

---

## 9. 修复清单（含先红后绿证据）

| # | 文件 | 改动 | 回归测试 |
|---|------|------|----------|
| 1 | `apps/api/src/worker.ts:209-259` | `writeHeartbeat` 的租约续期包进 try/catch（失败只损失一次心跳，租约沿用上次到期时间；真丢租约仍由 mismatch 检查 abort + reaper 回收）；`recordWorkerHeartbeat` 保持原有边界；`logHeartbeatIfVerbose` 也加边界 | `apps/api/src/worker.test.ts`「keeps claiming jobs when a heartbeat lease renewal throws」<br>**红**：把 catch 改回 `throw err`（等价修复前）→ 1 failed；**绿**：恢复后 9/9 passed |
| 2 | `packages/shared/src/amazon-url.ts`（新增 `isAmazonOwnedHost`/`assertAmazonNavigationUrl`）、`packages/shared/src/index.ts`（导出）、`apps/api/src/amazon/urls.ts:26` | 采集器导航 sink 加 Amazon 域名守卫 | `apps/api/src/amazon/urls.test.ts`（29 用例）+ `packages/shared/src/amazon-url.test.ts`<br>**红**：注释掉 `assertAmazonNavigationUrl` → 8 failed；**绿**：恢复后 26→29 passed |
| 3 | `apps/api/src/amazon/urls.ts:50` | ASIN 作为单段 `encodeURIComponent` 拼 path（P3 加固，行为等价） | `urls.test.ts`「cannot be steered off the marketplace by a corrupt ASIN」 |

未改文件（明确不动）：`apps/api/src/store/**`（含 Store 组已接入的 `validateCategoryInput`）、`apps/api/src/routes/**`、`apps/web/**`、`apps/desktop/**`。

**桌面端影响确认（lead 要求）**：`apps/desktop/src/browser-security.ts#resolveExternalUrl` 与 `apps/web` 都**不 import** `packages/shared/src/amazon-url.ts`（全仓 grep 已确认），`resolveExternalUrl` 仍按自己的规则放行任意 http(s) 外链（含 `chatgpt.com` / `auth.openai.com` OAuth 域名）与 `https://<marketplace>/dp/<asin>`、Amazon 登录页。本次只新增导出、未改 `isAllowedAmazonHost`/`assertAmazonUrl` 的任何语义，桌面 OAuth 链路**不受影响**；`assertAmazonNavigationUrl` 的唯一调用点是 `apps/api/src/amazon/urls.ts`（+ Store 组主动接入的 `store/validation.ts`）。

---

## 10. 验证结果

| 命令 | 结果 |
|---|---|
| `npm --workspace @amazon-monitor/shared run test` | ✅ 32 文件 / **414** 用例（基线 32/237，新增 177 条 SSRF/守卫矩阵） |
| `npm --workspace @amazon-monitor/api run test:unit` | ✅ 173 文件 / **1258** 用例，一次通过，无超时类失败（串行单跑，未与其它组并发） |
| `cd apps/api && npx tsc --noEmit` | ✅ exit 0 |
| `npx tsc -p tsconfig.scripts.json` | ✅ exit 0 |

> 备注：`packages/shared` 的 `dist/` 是 api 单测/tsc 的解析目标，改完 shared 需先 `npm run build --workspace @amazon-monitor/shared`（我已在验证前构建；`test:unit` 本身不带 pretest 钩子）。

---

## 11. P2/P3 未修清单与建议（供 lead 分派）

**P2（需跨范围改动）**

1. 通知发送日志掩蔽 webhook token —— `notifier.ts` + `routes/notifications` + `store`（可先只改 `notifier.ts` 侧写库值）。
2. `server.ts` 加 `app.set("trust proxy", 1)`（或按部署拓扑配置）并复核 `express-rate-limit` key；否则反代后登录限速变全站锁。另建议 `req.ip` 相关审计字段统一从同一处取。
3. 代理池耗尽策略：`proxy-pool.ts` 返回显式"无可用代理"状态，由 `browser.ts`/collector 决定"拒绝启动并记一次 error"，避免静默直连暴露服务端 IP。
4. Markdown 报告转义采集标题（`packages/shared/src/markdown-reports.ts`）：需产品确认是否接受报告文本变化（建议只对 `title` 做 `\` 前缀 + 竖线替换，保留可读性）。
5. PG 下拆小 pipeline 写事务 / 合并批量写（`insertRowsInBatches`），降低长事务窗口。
6. 部署拓扑文档化（API 进程 + worker 进程的数量与角色）。

**P3（加固建议）**

1. `page-guards.ts` 对整段截图文件名再做白名单净化。
2. `captureScreenshot` 只在截图成功后返回路径（失败返回 `"(screenshot failed)"`）。
3. `db-backup-cli.ts` 把 `--output` 限制在 `data/backups/` 下（或要求 `--force` 才允许目录外）。
4. `express.json` limit 与 Excel 5MB 上限对齐（或把 xlsx 导入改为 `multipart/form-data` 流式）。
5. `notifications/senders.ts` Feishu `fetch` 加 `signal: AbortSignal.timeout(…)`。
6. `marketplace-fidelity.ts` 的 `amazonSiteSuffix` 增补 `m.` 前缀（需先确认桌面 UA 下 Amazon 不会真跳 m. 站）。
7. `store/password.ts` scrypt 参数提高（N=2^17）或迁移 argon2id（Store 组）。
8. `DATA_SOURCE_CREDENTIALS_KEY` 支持 keyring（按 `keyVersion` 选择解密 key）。
9. `notifications/intelligence-brief-renderer.ts` 的 `renderInlineLink` 只接受 http(s) URL。
10. `detail-collector-page.ts#openDetailPage` 对抓取到的 `productUrl` 复用 `assertAmazonNavigationUrl`（需先确认 Sponsored 卡片不会给跨站链接）。
11. `assertAmazonUrl` 可选收紧端口（只允许缺省/80/443）。
