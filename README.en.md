<div align="center">

<h1>Amazon Monitor</h1>

<p><strong>Keyword competitor price &amp; rank monitoring for Amazon</strong></p>
<p>From keyword and category collection to competitor insight, SKU operations and human-approved AI actions.</p>

<p>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-1.24.0-2563eb?style=flat-square" alt="Version 1.24.0"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-22.12%2B-339933?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.12 or later"></a>
  <a href="apps/web/package.json"><img src="https://img.shields.io/badge/Vue-3-4FC08D?style=flat-square&amp;logo=vuedotjs&amp;logoColor=white" alt="Vue 3"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&amp;logo=typescript&amp;logoColor=white" alt="TypeScript 5.9"></a>
  <a href="apps/api/src/store/db.ts"><img src="https://img.shields.io/badge/SQLite-Node.js_builtin-003B57?style=flat-square&amp;logo=sqlite&amp;logoColor=white" alt="Node.js built-in SQLite"></a>
  <a href="apps/desktop/package.json"><img src="https://img.shields.io/badge/Electron-43-47848F?style=flat-square&amp;logo=electron&amp;logoColor=white" alt="Electron 43"></a>
</p>

<p>
  <a href="https://github.com/facron2004/amazon-monitor/actions/workflows/windows-release-verify.yml"><img src="https://img.shields.io/badge/Windows_x64-NSIS-0078D4?style=flat-square" alt="Windows x64 NSIS package"></a>
  <a href="https://github.com/facron2004/amazon-monitor/actions/workflows/macos-arm64-package.yml"><img src="https://img.shields.io/badge/macOS_ARM64-DMG-000000?style=flat-square&amp;logo=apple&amp;logoColor=white" alt="macOS ARM64 DMG package"></a>
</p>

<p><a href="README.md">简体中文（主文档）</a> · <strong>English</strong></p>

<p>
  <a href="#overview">Overview</a> ·
  <a href="#capabilities">Capabilities</a> ·
  <a href="#collection-and-data-quality">Collection</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#build-and-desktop-packaging">Packaging</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

</div>

## Overview

Amazon Monitor is a local-first workspace for Amazon operations teams. It collects search result pages, Best Sellers rankings and product detail pages with Playwright, then turns public market signals plus your own SKU metrics, rules and AI suggestions into tasks that can be followed up and reviewed.

- **Local-first** — runs as a web app or an Electron desktop app; business data, snapshots and audit trails live in a local SQLite file and are not shared with external services by default.
- **9 marketplaces** — US, CA, UK, DE, FR, IT, ES, JP and AU. Prices are formatted per marketplace currency and the delivery location uses a per-site postal code.
- **Organization isolation** — keywords, categories, competitors, reports and tasks are scoped by organization; write operations are authorized on the server.
- **Human approval** — rules and agents only produce suggestions and proposals; writes require explicit human approval.

```mermaid
flowchart LR
  A["Search / BSR / detail pages · CSV-XLSX import"] --> B["Playwright collection · parsing · guards · quality"]
  B --> C["SQLite snapshots, facts, freshness, evidence"]
  C --> D["Rules, diffs, signals and insight events"]
  D --> E["Overview / categories / competitors / action center"]
  E --> F["Agent suggestions and human approval"]
  E --> G["Tasks, SOPs, promotions, reports and notifications"]
  F --> G
```

## Capabilities

| Module | What it does |
| --- | --- |
| Keyword monitoring | Search rank, price, Coupon, Deal, rating and review counts, plus badges, "bought in past month", market size, ads pressure and keyword competition strength |
| Category intelligence | Best Sellers Top 100 with rank diffs, brand matrix (price band, badges, monthly demand, five-star share), new-product breakouts and promo radar |
| Competitor pool | Add competitors manually, from CSV, BSR or agent evidence; sort and filter by price band, track price activity and review themes |
| Own SKU operations | Daily sales, ads, inventory, profit, listing and review VOC aggregation with risk/opportunity scoring and a 360° SKU view |
| Action center | Insight events, ASIN dossiers, tasks, promotion schedules and SOPs with execution notes and automatic review |
| AI agents | Seven business agents with run audit and quality feedback; the desktop agent adds natural-language tasks, read-only tools, approvals and event replay |
| Data sources & collectors | CSV/XLSX import, read-only SP-API sync, row-level errors, worker heartbeat, queue, data freshness, collector health score and failure analytics |
| Reports & notifications | Daily, weekly and monthly reports archived as PDF / Markdown / Excel, delivered over SMTP or Feishu |

### AI agents

| Agent | Purpose |
| --- | --- |
| AI Daily Operator | Builds the "top five things today" from events, open tasks and SKU risks |
| Product Research | Analyses categories, brands and price bands; drafts a product validation plan |
| Competitor Analyst | Explains competitor price, rank, review and promotion changes |
| Listing Optimizer | Drafts titles, bullets, images and A+ content from existing evidence |
| Ads Analyst | Finds wasted spend, negative keyword candidates and scaling opportunities |
| Review VOC | Extracts review themes and remediation, support and product opportunities |
| Report Writer | Assembles business reports, events and pending approvals |

## Collection and data quality

| Marketplace | Domain | Currency | Default delivery ZIP |
| --- | --- | --- | --- |
| United States | `amazon.com` | USD | 97201 |
| Canada | `amazon.ca` | CAD | M5V 2T6 |
| United Kingdom | `amazon.co.uk` | GBP | SW1A 1AA |
| Germany | `amazon.de` | EUR | 10115 |
| France | `amazon.fr` | EUR | 75001 |
| Italy | `amazon.it` | EUR | 00144 |
| Spain | `amazon.es` | EUR | 28001 |
| Japan | `amazon.co.jp` | JPY | 100-0001 |
| Australia | `amazon.com.au` | AUD | 2000 |

- **Detail-page signals** — BSR, badges, "bought in past month", rating distribution (5★–1★), seller / shipper, availability, date first available, and listing assets (A+, video, brand story) flow into keyword snapshots, category snapshots and the competitor pool.
- **Quality grading** — BSR snapshots are graded `ok` / `partial` / `empty` from expected row counts, unique ASINs and rank coverage. Partial data is still stored and tagged with the missing ranks (for example `Missing ranks: 91-100`).
- **Collector health** — a 0–100 score is derived from failure rate, detail pages in cooldown, review supplement rate, detail time share, keyword partial rate, category quality, detail-cache hit rate and browser reuse, and it comes with the next action to take.
- **Performance** — a process-wide detail cache shared across jobs, a warm Chromium reused between jobs, delivery-ZIP and detail-page cooldowns, a detail failure circuit breaker, and a soft deadline that commits partial results instead of discarding a job.
- **Retention** — the worker prunes execution logs (180 days) and diagnostic screenshots (30 days) on start-up and every 24 hours; the collector center also offers manual pruning.

## Quick start

Requires **Node.js ≥ 22.12.0**, **npm ≥ 10** and network access to the target Amazon marketplaces. The project uses the built-in `node:sqlite`.

```bash
git clone https://github.com/facron2004/amazon-monitor.git
cd amazon-monitor
npm ci
npm run build:shared
npm run build:agent
node node_modules/playwright/cli.js install chromium
```

Copy [`.env.example`](.env.example) to `.env` only when you need notifications, scheduling or a custom database path:

```powershell
# Windows PowerShell
if (-not (Test-Path -LiteralPath .env)) { Copy-Item -LiteralPath .env.example -Destination .env }
```

```bash
# macOS / Linux
test -f .env || cp .env.example .env
```

Start the dev servers and, in a second terminal, the queue worker:

```bash
npm run dev      # API :4000 + Web :5188
npm run worker   # collection queue worker
```

| Entry point | Default URL |
| --- | --- |
| Web dev UI | [http://127.0.0.1:5188](http://127.0.0.1:5188) |
| API | [http://127.0.0.1:4000](http://127.0.0.1:4000) |
| Readiness | [http://127.0.0.1:4000/api/ready](http://127.0.0.1:4000/api/ready) |
| OpenAPI document | [http://127.0.0.1:4000/api/openapi.json](http://127.0.0.1:4000/api/openapi.json) |

The API documentation is only exposed in development or with `EXPOSE_API_DOCS=true`; a production build returns 404 by default.

On first use, create the first administrator, add a keyword or category monitor, and start a collection. The system never seeds demo data.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4000` | API port |
| `DB_PATH` | `data/amazon-monitor.sqlite` | SQLite location for source runs |
| `SQLITE_BUSY_TIMEOUT_MS` | `10000` | SQLite write-lock wait limit |
| `ENABLE_CRON` | `true` | Scheduled collection, notification and sync jobs |
| `RUN_WORKER` | `false` | Start the worker inside the API process |
| `PUBLIC_BASE_URL` | unset | Public base URL for email dashboard links and Feishu Excel downloads |
| `VITE_DEV_API_PROXY_TARGET` | `http://127.0.0.1:4000` | Web dev proxy target |
| `AMAZON_MARKETPLACE_FIDELITY` | `strict` | Rejects geo-redirected collection instead of storing foreign-market data (`warn` / `off` available) |
| `AMAZON_COLLECT_DETAIL_CACHE_ITEMS` | `5000` | Process-wide detail cache entry limit (`0` disables) |
| `AMAZON_BROWSER_REUSE` / `AMAZON_BROWSER_IDLE_MS` | `true` / `60000` | Warm browser reuse between jobs |
| `AMAZON_ADS_PRESSURE_THRESHOLD_POINTS` | `15` | Ads-pressure event threshold in percentage points |
| `AMAZON_BRAND_CONCENTRATION_THRESHOLD_POINTS` | `10` | Brand-concentration signal threshold in CR3 points |
| `AMAZON_RETENTION_INTERVAL_HOURS` / `_LOG_DAYS` / `_SCREENSHOT_DAYS` | `24` / `180` / `30` | Retention sweep interval and windows |
| `AGENT_SDK_ENABLED` | `false` | External agent model calls |
| `AGENT_RUN_TIMEOUT_MS` | `600000` | Overall agent run timeout |
| `INSIGHT_REPORT_LLM_ENABLED` | `false` | External AI summaries for reports |
| `SP_API_CONNECTOR_ENABLED` | `false` | Read-only SP-API connector |

`.env` only loads keys on the server whitelist, and every variable documented in `.env.example` is on that whitelist (`VITE_*` values are read by Vite). Model switches, model names and API keys can come from `.env` or from real process environment variables; desktop model connections are configured in the agent center. See [`.env.example`](.env.example) for the full template and the [operations guide](docs/operations-guide.md) for SMTP, Feishu, collection tuning and backups.

## Build and desktop packaging

After building all workspaces the API serves `apps/web/dist`:

```bash
npm run build
npm start
```

Open [http://127.0.0.1:4000](http://127.0.0.1:4000). To process the queue, run `node --no-warnings apps/api/dist/worker.js` in another terminal.

| Target | Command |
| --- | --- |
| Windows x64 NSIS installer | `npm --workspace @amazon-monitor/desktop run package:win` |
| macOS Apple Silicon DMG | `npm --workspace @amazon-monitor/desktop run package:mac:arm64` |
| Windows installer and runtime verification | `npm run verify:release:win` |

Desktop artifacts are written to `release/electron/`. macOS packaging requires a Mac or a macOS runner and currently produces an unsigned DMG. Both platform badges point at manually triggered GitHub Actions workflows.

## Development and verification

| Command | Purpose |
| --- | --- |
| `npm run dev:api` / `npm run dev:web` | Start API or Web alone |
| `npm test` | Unit tests for the shared, agent, api, web and desktop workspaces (run serially) |
| `npm run test:browser` | Playwright browser suite; installs Chromium when missing |
| `npm run typecheck` | Build shared, API and Web and check types |
| `npm run verify:openapi-routes` | Two-way Express route / OpenAPI contract check |
| `npm run audit:web-visual` | Table overflow, button contrast and density budget audit |
| `npm run verify:web-tokens` | Gate that blocks hard-coded colors outside the design tokens |
| `npm run agent:eval` | Agent gold-set evaluation |
| `npm run collect` / `collect:keyword` / `collect:category` | CLI collection |
| `npm run collect:review-voc` / `collect:competitor-voc` | Review collection for own products / competitors |
| `npm run backup:db` | Verified SQLite backup |
| `npm run verify` | Full release gate: production build, script typecheck, route contracts, unit tests, bundle and token gates, SP-API shadow evidence, backup drill, browser tests and dependency audit |

Before opening a pull request:

```bash
npx tsc --noEmit --project apps/api/tsconfig.json
npx vue-tsc --noEmit --project apps/web/tsconfig.json
npm test
```

Coding conventions, dependency direction and migration workflow live in [AGENTS.md](AGENTS.md). The API stays on Express 4.x and nested transactions use SAVEPOINT.

## Project structure

```text
amazon-monitor/
├── apps/
│   ├── api/       # Express API, collection pipelines, worker, SQLite store, reports
│   ├── web/       # Vue 3 operations workspace (22 primary views)
│   ├── agent/     # Agent orchestration, read-only tools, workflows and evaluation
│   └── desktop/   # Electron main process, bridges and packaging
├── packages/
│   └── shared/    # Shared domain contracts, business rules and pure functions
├── scripts/       # Start-up, data validation, benchmarks and release gates
├── tools/         # Queue troubleshooting utilities
├── tests/         # Cross-workspace e2e tests
├── docs/          # Features, operations, design, acceptance and history
└── data/          # Local database and collection evidence
```

## Documentation

| Document | Contents |
| --- | --- |
| [Feature and architecture guide](docs/feature-guide.md) | Agent interfaces, SKU operations, category intelligence and isolation (Chinese) |
| [Deployment and operations guide](docs/operations-guide.md) | Build and release, CLI, collection tuning, SMTP / Feishu, backups, troubleshooting (Chinese) |
| [Current feature inventory](docs/current-features.md) | Implemented capabilities and version boundaries (baseline 1.1.0; the changelog is authoritative for later changes) (Chinese) |
| [Agent V1 acceptance](docs/AGENT_V1_ACCEPTANCE.md) | Runtime, tools, approvals and desktop acceptance (Chinese) |
| [Agent gold evaluation](docs/AGENT_GOLD_EVALUATION.md) | Evaluation set, how to run it and quality checks (Chinese) |
| [Review retrieval and metering](docs/REVIEW_RETRIEVAL_AND_METERING.md) | Review/QA import, hybrid retrieval, source jump-back and token metrics (Chinese) |
| [Real data foundation](docs/PRD_V0.7_REAL_DATA_FOUNDATION.md) · [SP-API shadow reconciliation](docs/REAL_STORE_SHADOW_RECONCILIATION.md) | SP-API scope and real-store acceptance evidence (Chinese) |
| [Changelog](CHANGELOG.md) · [Archive](docs/archive/) | Version history and process archive |

## Versioning

The project follows semantic versioning. Every `package.json` and `apps/web/src/constants/version.ts` are bumped together, and each release is recorded in [CHANGELOG.md](CHANGELOG.md) with `feat:` / `fix:` / `refactor:` / `chore:` / `docs:` / `perf:` prefixed entries.
