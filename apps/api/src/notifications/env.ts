import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Keys `.env` may contribute to `process.env`.
 *
 * Every variable documented in `.env.example` has to be listed here: anything
 * missing is silently ignored by `loadEnv()`, which turns a documented knob into
 * a no-op. `env.test.ts` asserts this stays in sync with the template.
 */
export const ALLOWED_ENV_KEYS = new Set([
  // SMTP
  "SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASS", "SMTP_FROM",
  "SMTP_REQUIRE_TLS", "SMTP_TIMEOUT_MS", "SMTP_PROXY",
  // Notifications / security
  "FEISHU_WEBHOOK", "PUBLIC_BASE_URL",
  "ALLOWED_ORIGINS", "EXPOSE_API_DOCS",
  // Server / database
  "PORT", "DB_PATH", "SQLITE_BUSY_TIMEOUT_MS", "ENABLE_CRON", "RUN_WORKER", "WEB_DIST_PATH",
  // Readiness gate and one-time first-run admin bootstrap.
  "WORKER_REQUIRED", "AMAZON_MONITOR_SETUP_TOKEN", "DESKTOP_SETUP_TOKEN", "ADMIN_INITIAL_PASSWORD",
  // Reverse-proxy deployments must opt in explicitly, otherwise rate limiting and
  // logs only ever see the proxy's address (see server.ts#trust proxy).
  "TRUST_PROXY",
  "DATABASE_URL", "DATABASE_SCHEMA", "POSTGRES_PASSWORD",
  "PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD", "PGPASSFILE", "PGSSLMODE",
  // Agent runtime — model switches, names and keys
  "AGENT_SDK_ENABLED", "AGENT_PRIMARY_MODEL", "AGENT_FALLBACK_MODEL", "AGENT_REASONING_EFFORT",
  "AGENT_MAX_TURNS", "AGENT_RUN_TIMEOUT_MS", "AGENT_MODEL_PRICING_JSON", "OPENAI_API_KEY",
  // Separate data-sharing opt-ins: report summaries and review embeddings
  "INSIGHT_REPORT_LLM_ENABLED", "INSIGHT_REPORT_LLM_API_KEY", "INSIGHT_REPORT_LLM_MODEL",
  "INSIGHT_REPORT_LLM_BASE_URL", "INSIGHT_REPORT_LLM_TIMEOUT_MS",
  "REVIEW_EMBEDDING_ENABLED", "REVIEW_EMBEDDING_BASE_URL", "REVIEW_EMBEDDING_API_KEY",
  "REVIEW_EMBEDDING_MODEL", "REVIEW_EMBEDDING_DIMENSION", "REVIEW_EMBEDDING_USD_PER_MILLION_INPUT_TOKENS",
  // Worker tuning
  "AMAZON_COLLECT_MAX_RETRIES", "AMAZON_COLLECT_POLL_INTERVAL_MS", "AMAZON_WORKER_CONCURRENCY",
  "AMAZON_WORKER_JOB_TIMEOUT_MS", "AMAZON_WORKER_HEARTBEAT_MS", "AMAZON_WORKER_REAPER_INTERVAL_MS",
  "AMAZON_WORKER_LEASE_MS", "AMAZON_WORKER_DRAIN_TIMEOUT_MS",
  // SP-API connector (credentials stay server-side only)
  "SP_API_CONNECTOR_ENABLED", "DATA_SOURCE_CREDENTIALS_KEY", "DATA_SOURCE_CREDENTIALS_KEY_VERSION", "SP_API_SYNC_FIXTURE_DIR",
  // Keyword / detail collection tuning
  "AMAZON_COLLECT_KEYWORD_CONCURRENCY", "AMAZON_COLLECT_DETAIL_CONCURRENCY",
  "AMAZON_COLLECT_DETAIL_CACHE_ITEMS", "AMAZON_COLLECT_MAX_DETAIL_PRODUCTS",
  "AMAZON_COLLECT_TIMEOUT_MS", "AMAZON_COLLECT_SEARCH_RETRIES", "AMAZON_COLLECT_SEARCH_RETRY_DELAY_MS",
  "AMAZON_COLLECT_DETAIL_TIMEOUT_MS", "AMAZON_COLLECT_PAGE_DELAY_MS", "AMAZON_COLLECT_DETAIL_SETTLE_MS",
  "AMAZON_DETAIL_RETRY_FAILURES", "AMAZON_DETAIL_RETRY_COOLDOWN_HOURS",
  "AMAZON_COLLECT_DETAIL_WAIT_UNTIL", "AMAZON_COLLECT_DETAIL_FAILURE_LIMIT",
  "AMAZON_SEARCH_EXPECTED_CARDS", "AMAZON_SEARCH_SCROLL_PASSES",
  "AMAZON_SEARCH_SCROLL_DELAY_MS", "AMAZON_SEARCH_STABLE_PASSES",
  "AMAZON_SEARCH_MIN_REQUEST_INTERVAL_MS", "AMAZON_SEARCH_JITTER_MS", "AMAZON_SEARCH_BLOCK_PENALTY_MS",
  "AMAZON_DETAIL_MIN_REQUEST_INTERVAL_MS", "AMAZON_DETAIL_JITTER_MS", "AMAZON_DETAIL_BLOCK_PENALTY_MS",
  "AMAZON_COLLECT_RETRY_JITTER_RATIO", "AMAZON_COLLECT_SAVE_RESERVE_MS",
  "AMAZON_COLLECT_BLOCKED_COOLDOWN_MS", "AMAZON_COLLECT_BREAKER_THRESHOLD", "AMAZON_COLLECT_BREAKER_PAUSE_MS",
  "AMAZON_MARKETPLACE_FIDELITY",
  // Review VOC collection (own products + tracked competitors)
  "AMAZON_REVIEW_SYNC_TTL_HOURS", "AMAZON_REVIEW_COLLECTION_CONCURRENCY", "AMAZON_REVIEW_MAX_PAGES",
  "AMAZON_REVIEW_TIMEOUT_MS", "AMAZON_REVIEW_RETRIES", "AMAZON_REVIEW_RETRY_DELAY_MS", "AMAZON_REVIEW_PAGE_DELAY_MS",
  "AMAZON_REVIEW_MIN_REQUEST_INTERVAL_MS", "AMAZON_REVIEW_JITTER_MS",
  "AMAZON_REVIEW_BLOCK_PENALTY_MS", "AMAZON_REVIEW_RETRY_JITTER_RATIO",
  "AMAZON_REVIEW_BREAKER_THRESHOLD", "AMAZON_REVIEW_BREAKER_PAUSE_MS",
  "AMAZON_REVIEW_BLOCKED_COOLDOWN_MS", "AMAZON_COMPETITOR_VOC_MAX_TARGETS",
  "AMAZON_REVIEW_CRITICAL_PAGES", "AMAZON_REVIEW_TOP_STAR_PAGES", "AMAZON_REVIEW_TOP_STAR_POSITIVE_SHARE", "AMAZON_REVIEW_CRITICAL_NEGATIVE_THRESHOLD",
  "AMAZON_REVIEW_TOP_PASS_PAGES", "AMAZON_REVIEW_TOP_PASS_THRESHOLD",
  "AMAZON_ADS_PRESSURE_THRESHOLD_POINTS",
  "AMAZON_BRAND_CONCENTRATION_THRESHOLD_POINTS",
  "AMAZON_RETENTION_LOG_DAYS", "AMAZON_RETENTION_SNAPSHOT_DAYS", "AMAZON_RETENTION_CATEGORY_SNAPSHOT_DAYS",
  "AMAZON_QUEUE_STUCK_MINUTES", "AMAZON_WORKER_VERBOSE_LOG",
  "AMAZON_OPPORTUNITY_RATING_FLOOR", "AMAZON_OPPORTUNITY_MIN_PRODUCTS",
  "AMAZON_RETENTION_SCREENSHOT_DAYS", "AMAZON_RETENTION_INTERVAL_HOURS",
  "AMAZON_COLLECT_BLOCK_RESOURCES", "AMAZON_COLLECT_WAIT_NETWORK_IDLE", "AMAZON_COLLECT_INCLUDE_LANGUAGE_PARAM",
  // Category / bestseller tuning
  "AMAZON_COLLECT_CATEGORY_RETRIES", "AMAZON_COLLECT_CATEGORY_CONCURRENCY",
  "AMAZON_CATEGORY_MIN_REQUEST_INTERVAL_MS", "AMAZON_CATEGORY_JITTER_MS", "AMAZON_CATEGORY_BLOCK_PENALTY_MS",
  "AMAZON_COLLECT_CATEGORY_BLOCK_RESOURCES", "AMAZON_COLLECT_CATEGORY_BLOCK_IMAGES",
  "AMAZON_BESTSELLER_PAGE_SIZE", "AMAZON_BESTSELLER_EXTRA_PAGES",
  "AMAZON_BESTSELLER_SCROLL_PASSES", "AMAZON_BESTSELLER_SCROLL_DELAY_MS",
  "AMAZON_BESTSELLER_MIN_SCROLL_PASSES", "AMAZON_BESTSELLER_STABLE_PASSES",
  "AMAZON_BESTSELLER_DETAIL_TOP_N", "AMAZON_BESTSELLER_PROMO_DETAIL_TOP_N",
  "AMAZON_BESTSELLER_VIEWPORT_WIDTH", "AMAZON_BESTSELLER_VIEWPORT_HEIGHT",
  // Proxy / browser
  "AMAZON_COLLECT_PROXY_MAX_FAILURES", "AMAZON_COLLECT_PROXY_COOLDOWN_MS",
  "AMAZON_COLLECT_PROXY_TTL_MS", "AMAZON_COLLECT_PROXY_FAIL_CLOSED",
  "AMAZON_COLLECT_PROXY_API", "AMAZON_COLLECT_PROXIES",
  "PLAYWRIGHT_HEADLESS", "PLAYWRIGHT_EXECUTABLE_PATH", "PLAYWRIGHT_BROWSER_CHANNEL",
  "AMAZON_BROWSER_REUSE", "AMAZON_BROWSER_IDLE_MS", "AMAZON_BROWSER_MAX_USES", "AMAZON_BROWSER_MAX_AGE_MS",
  // Location (per-site postal codes)
  "AMAZON_ZIP_CODE", "AMAZON_ZIP_CODE_CA", "AMAZON_ZIP_CODE_UK", "AMAZON_ZIP_CODE_DE", "AMAZON_ZIP_COOLDOWN_MS",
  "AMAZON_ZIP_SETUP_TIMEOUT_MS", "AMAZON_ZIP_INTERACTION_TIMEOUT_MS",
  "AMAZON_ZIP_CODE_FR", "AMAZON_ZIP_CODE_IT", "AMAZON_ZIP_CODE_ES", "AMAZON_ZIP_CODE_JP", "AMAZON_ZIP_CODE_AU"
]);

export function loadEnv() {
  try {
    const currentFile = fileURLToPath(import.meta.url);
    const configuredPath = cleanEnvValue(process.env.AMAZON_MONITOR_ENV_FILE);
    const searchPaths = [
      ...(configuredPath ? [path.resolve(process.cwd(), configuredPath)] : []),
      path.join(process.cwd(), ".env"),
      path.join(process.cwd(), "../..", ".env"),
      path.resolve(path.dirname(currentFile), "../../../../..", ".env")
    ];
    const seenPaths = new Set<string>();
    for (const envPath of searchPaths) {
      const normalizedPath = path.resolve(envPath);
      if (seenPaths.has(normalizedPath)) continue;
      seenPaths.add(normalizedPath);
      if (fs.existsSync(normalizedPath)) {
        const content = fs.readFileSync(normalizedPath, "utf-8");
        for (const line of content.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith("#")) continue;
          const index = trimmed.indexOf("=");
          if (index > 0) {
            const key = trimmed.slice(0, index).trim();
            // Only load whitelisted keys and don't override existing values
            if (!ALLOWED_ENV_KEYS.has(key)) continue;
            if (process.env[key] !== undefined) continue;
            let val = trimmed.slice(index + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
              val = val.slice(1, -1);
            }
            process.env[key] = val;
          }
        }
        break;
      }
    }
  } catch (error) {
    console.warn("[Env] Failed to load .env file:", error);
  }
}

export function numberEnv(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function booleanEnv(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  if (/^(1|true|yes|on)$/i.test(value.trim())) return true;
  if (/^(0|false|no|off)$/i.test(value.trim())) return false;
  return undefined;
}

export function cleanEnvValue(value: string | undefined): string | undefined {
  const cleaned = value?.trim();
  return cleaned ? cleaned : undefined;
}
