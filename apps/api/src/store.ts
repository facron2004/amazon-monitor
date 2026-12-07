import type { DatabaseSync } from "node:sqlite";
import {
  buildCategoryDailyKpiSnapshot,
  buildCategorySnapshotDiff,
  isoDateOffset,
} from "@amazon-monitor/shared";
import { createAdsStore } from "./store/ads-store.js";
import { createAgentOsStore } from "./agent-os/store.js";
import { createIntelligenceStore } from "./agent-os/intelligence-store.js";
import { createActionExecutionStore } from "./agent-os/action-execution-store.js";
import { createAgentStore } from "./store/agent-store.js";
import { createAiRunStore } from "./store/ai-run-store.js";
import {
  mapCompetitor,
  type CompetitorRow,
} from "./store/competitor-mappers.js";
import { openDatabase } from "./store/db.js";
import { createBsrStore } from "./store/bsr-store.js";
import { createCategoryInsightStore } from "./store/category-insight-store.js";
import { createCategoryPriceStore } from "./store/category-price-store.js";
import { createCategorySnapshotStore } from "./store/category-snapshot-store.js";
import { createCommerceStoreStore } from "./store/commerce-store-store.js";
import { createCompetitorStore } from "./store/competitor-store.js";
import { createCompetitorVocStore } from "./store/competitor-voc-store.js";
import { createDetailRetryStore } from "./store/detail-retry-store.js";
import { loadCategorySnapshotContexts } from "./store/category-snapshot-context.js";
import { createDashboardStore } from "./store/dashboard-store.js";
import { createDataSourceStore } from "./store/data-source-store.js";
import { createDataSourceHealthStore } from "./store/data-source-health-store.js";
import { createDataSourceMappingStore } from "./store/data-source-mapping-store.js";
import { createDataSourceOverrideStore } from "./store/data-source-override-store.js";
import { createDataSourceSpApiStore } from "./store/data-source-sp-api-store.js";
import { createSpApiFactStore } from "./store/sp-api-fact-store.js";
import { createIdentityStore } from "./store/identity-store.js";
import { createInventoryStore } from "./store/inventory-store.js";
import { createKeywordSnapshotStore } from "./store/keyword-snapshot-store.js";
import { getKeywordRankMatrix } from "./store/keyword-rank-matrix-store.js";
import { createInsightEventStore } from "./store/insight-event-store.js";
import { createListingHealthStore } from "./store/listing-health-store.js";
import { createMonitorStore } from "./store/monitor-store.js";
import { createNotificationStore } from "./store/notification-store.js";
import { createOperationalStore } from "./store/operational-store.js";
import { createProductActivityStore } from "./store/product-activity-store.js";
import { createProductStore } from "./store/product-store.js";
import { createProfitStore } from "./store/profit-store.js";
import { createPromotionStore } from "./store/promotion-store.js";
import { createQueueStore } from "./store/queue-store.js";
import { createReportStore } from "./store/report-store.js";
import { createReviewVocStore } from "./store/review-voc-store.js";
import { createReviewDocumentStore } from "./store/review-document-store.js";
import { createDataCoverageStore } from "./store/data-coverage-store.js";
import { createReviewIssueStore } from "./store/review-issue-store.js";
import { createReviewEmbeddingStore } from "./store/review-embedding-store.js";
import { createRuleStore } from "./store/rule-store.js";
import { createSopStore } from "./store/sop-store.js";
import { createTaskStore } from "./store/task-store.js";
import { createWorkerStore } from "./store/worker-store.js";
import { nowIso, withTransaction } from "./store/sql-utils.js";
import { toStoreDatabase } from "./store/sqlite-store-database.js";
import type { Store } from "./store/types.js";
import type { StoreDatabase } from "./store/store-database.js";

export type { ClaimedCollectJob, KeywordInput, Store } from "./store/types.js";
export { buildBsrRankChanges } from "./store/bsr-rank-changes.js";
export {
  hasEarlierBsrHistory,
  previousUsableBsrDate,
} from "./store/bsr-history-queries.js";
export {
  initSchema,
  configureDatabase,
  openDatabase,
  sqliteBusyTimeoutMs,
} from "./store/db.js";

export interface AppStoreHandle<Database extends StoreDatabase = StoreDatabase> {
  store: Store;
  /** Raw database handle, for modules that work directly on the schema. */
  db: Database;
  checkpoint(): void;
  close(): void;
}

export function openAppStore(dbPath = "data/amazon-monitor.sqlite"): Store {
  return openAppStoreHandle(dbPath).store;
}

export function openAppStoreHandle(dbPath = "data/amazon-monitor.sqlite"): AppStoreHandle<DatabaseSync> {
  const db = openDatabase(dbPath);
  // Keep the planner statistics fresh as the append-only tables grow; this is a
  // no-op on a fresh database and cheap relative to a full ANALYZE.
  db.exec("PRAGMA optimize");
  return {
    store: createStore(db),
    db,
    checkpoint() {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    },
    close() {
      db.close();
    },
  };
}

export function createStore(rawDb: StoreDatabase): Store {
  // SQLite 的 `lastInsertRowid` 在被 `ON CONFLICT DO NOTHING` 吞掉的插入上会返回
  // 上一条语句的陈旧 rowid；PG shim 返回 0。这里统一成「没写行就是 0」，
  // 避免读路径拿到指向另一行的 id（见 store/sqlite-store-database.ts）。
  const db = toStoreDatabase(rawDb);
  const categorySnapshotStore = createCategorySnapshotStore(db);

  return {
    ...createMonitorStore(db),
    ...createNotificationStore(db),
    ...createOperationalStore(db),
    ...createBsrStore(db),
    ...createInsightEventStore(db),
    ...createKeywordSnapshotStore(db),
    ...createCompetitorStore(db),
    ...createCompetitorVocStore(db),
    ...createDetailRetryStore(db),
    ...createDashboardStore(db),
    ...categorySnapshotStore,
    ...createCategoryPriceStore(db, categorySnapshotStore),
    ...createCategoryInsightStore(db),
    ...createProductActivityStore(db),
    ...createCommerceStoreStore(db),
    ...createPromotionStore(db),
    ...createProductStore(db),
    ...createAiRunStore(db),
    ...createAgentStore(db),
    ...createReviewDocumentStore(db),
    ...createDataCoverageStore(db),
    ...createReviewIssueStore(db),
    ...createReviewEmbeddingStore(db),
    agentOs: createAgentOsStore(db),
    agentOsIntelligence: createIntelligenceStore(db),
    agentOsActionExecutions: createActionExecutionStore(db),
    ...createListingHealthStore(db),
    ...createAdsStore(db),
    ...createReviewVocStore(db),
    ...createInventoryStore(db),
    ...createProfitStore(db),
    ...createRuleStore(db),
    ...createDataSourceStore(db),
    ...createDataSourceHealthStore(db),
    ...createDataSourceMappingStore(db),
    ...createDataSourceOverrideStore(db),
    ...createDataSourceSpApiStore(db),
    ...createSpApiFactStore(db),
    ...createReportStore(db),
    ...createQueueStore(db),
    ...createWorkerStore(db),
    ...createTaskStore(db),
    ...createSopStore(db),
    ...createIdentityStore(db),

    reset() {
      withTransaction(db, () => {
        db.exec(`
          DELETE FROM action_executions;
          DELETE FROM action_approvals;
          DELETE FROM action_proposals;
          DELETE FROM agent_os_action_proposals;
          DELETE FROM agent_os_workflow_runs;
          DELETE FROM agent_os_memory_entries;
          DELETE FROM agent_os_goals;
          DELETE FROM agent_os_intelligence_experiments;
          DELETE FROM agent_os_intelligence_decisions;
          DELETE FROM agent_os_intelligence_opportunities;
          DELETE FROM agent_os_action_executions;
          DELETE FROM agent_run_events;
          DELETE FROM agent_tool_calls;
          DELETE FROM agent_steps;
          DELETE FROM agent_messages;
          DELETE FROM agent_runs;
          DELETE FROM agent_sessions;
          DELETE FROM sessions;
          DELETE FROM workflow_period_reports;
          DELETE FROM workflow_daily_reports;
          DELETE FROM sp_api_inventory_latest;
          DELETE FROM sp_api_inventory_snapshots;
          DELETE FROM sp_api_sales_traffic_daily;
          DELETE FROM data_source_mapping_issues;
          DELETE FROM data_source_override_audits;
          DELETE FROM data_source_domain_health;
          DELETE FROM sp_api_connection_stores;
          DELETE FROM sp_api_connections;
          DELETE FROM data_source_sync_runs;
          DELETE FROM data_source_configs;
          DELETE FROM alert_rule_configs;
          DELETE FROM ai_runs;
          DELETE FROM ad_daily_metrics;
          DELETE FROM own_product_reviews;
          DELETE FROM own_product_review_sync;
          DELETE FROM review_issue_annotations;
          DELETE FROM review_embedding_chunks;
          DELETE FROM review_embedding_indexes;
          DELETE FROM review_embedding_cache;
          DELETE FROM review_embedding_calls;
          DELETE FROM competitor_review_documents;
          DELETE FROM product_inventory_settings;
          DELETE FROM product_profit_settings;
          DELETE FROM own_product_listing_snapshots;
          DELETE FROM own_product_daily_metrics;
          DELETE FROM promotion_plans;
          DELETE FROM own_products;
          DELETE FROM commerce_stores;
          DELETE FROM users;
          DELETE FROM organizations;
          DELETE FROM insight_event_tasks;
          DELETE FROM task_notes;
          DELETE FROM tasks;
          DELETE FROM sops;
          DELETE FROM amazon_worker_heartbeat;
          DELETE FROM amazon_collect_job_queue;
          DELETE FROM asin_watch_states;
          DELETE FROM insight_event_notes;
          DELETE FROM insight_events;
          DELETE FROM amazon_category_daily_report;
          DELETE FROM amazon_daily_report;
          DELETE FROM amazon_notification_send_log;
          DELETE FROM amazon_notification_schedule;
          DELETE FROM amazon_competitor_action_insight;
          DELETE FROM amazon_competitor_activity_event;
          DELETE FROM amazon_competitor_signal_log;
          DELETE FROM amazon_bsr_snapshot_quality;
          DELETE FROM amazon_bsr_rank_history;
          DELETE FROM amazon_product_price_history;
          DELETE FROM amazon_brand_matrix_snapshot;
          DELETE FROM amazon_product_master;
          DELETE FROM amazon_bestseller_rank_snapshot;
          DELETE FROM amazon_bestseller_category_monitor;
          DELETE FROM amazon_collect_task_log;
          DELETE FROM amazon_alert_log;
          DELETE FROM amazon_competitor_daily_change;
          DELETE FROM amazon_competitor_pool;
          DELETE FROM amazon_keyword_serp_snapshot;
          DELETE FROM amazon_keyword_monitor;
        `);
      });
    },

    runInTransaction(work: () => void, ensureActive?: () => void) {
      withTransaction(db, () => {
        ensureActive?.();
        work();
        ensureActive?.();
      });
    },

    getCategoryDetail(categoryId, date, orgId) {
      const category = this.getCategoryMonitor(categoryId, orgId);
      const snapshots = category
        ? this.listCategorySnapshots({ orgId, categoryId, date })
        : [];
      const contextByProduct = loadCategorySnapshotContexts(
        db,
        categoryId,
        date,
        orgId,
      );
      const yesterday = isoDateOffset(date, -1);
      const hasYesterdaySnapshot = category
        ? this.listCategorySnapshots({
            orgId,
            categoryId,
            date: yesterday,
            limit: 1,
          }).length > 0
        : false;
      const yesterdayKpiSnapshot = hasYesterdaySnapshot
        ? buildCategoryDailyKpiSnapshot(
            yesterday,
            this.listCategoryActivityEvents({
              orgId,
              categoryId,
              date: yesterday,
            }),
          )
        : null;
      return {
        category,
        snapshots: snapshots.map((snapshot) => ({
          ...snapshot,
          ...contextByProduct.get(`${snapshot.marketplace}:${snapshot.asin}`),
        })),
        brandMatrix: category
          ? this.listBrandMatrix({ orgId, categoryId, date })
          : [],
        signals: category
          ? this.listCategorySignals({ orgId, categoryId, date, limit: 200 })
          : [],
        report: category ? this.getCategoryReport(date, categoryId, orgId) : "",
        yesterdayKpiSnapshot,
      };
    },

    getCategoryDiff(categoryId, date, compareDate, orgId) {
      if (!this.getCategoryMonitor(categoryId, orgId)) {
        return buildCategorySnapshotDiff({
          categoryId,
          date,
          compareDate,
          current: [],
          comparison: [],
        });
      }
      return buildCategorySnapshotDiff({
        categoryId,
        date,
        compareDate,
        current: this.listCategorySnapshots({ orgId, categoryId, date }),
        comparison: this.listCategorySnapshots({
          orgId,
          categoryId,
          date: compareDate,
        }),
      });
    },

    addCategoryCompetitor(asin, categoryId, orgId) {
      const normalizedAsin = asin.trim().toUpperCase();
      const snapshot = this.listCategorySnapshots({
        orgId,
        categoryId,
        asin: normalizedAsin,
        limit: 1,
      })[0];
      if (!snapshot) {
        return null;
      }

      withTransaction(db, () => {
        this.upsertCompetitorsFromCategorySnapshots([snapshot], [], orgId);
        db.prepare(
          "UPDATE amazon_competitor_pool SET status = 1, updated_at = ? WHERE org_id = ? AND asin = ? AND marketplace = ?",
        ).run(nowIso(), orgId ?? 1, snapshot.asin, snapshot.marketplace);
      });
      const row = db
        .prepare(
          "SELECT * FROM amazon_competitor_pool WHERE org_id = ? AND asin = ? AND marketplace = ?",
        )
        .get(orgId ?? 1, snapshot.asin, snapshot.marketplace) as
        CompetitorRow | undefined;
      return row ? mapCompetitor(row) : null;
    },

    setKeyCompetitor(asin, isKeyCompetitor, orgId) {
      db.prepare(
        "UPDATE amazon_competitor_pool SET is_key_competitor = ?, updated_at = ? WHERE asin = ? AND (? IS NULL OR org_id = ?)",
      ).run(
        isKeyCompetitor ? 1 : 0,
        nowIso(),
        asin,
        orgId ?? null,
        orgId ?? null,
      );
      const row = db
        .prepare(
          "SELECT * FROM amazon_competitor_pool WHERE asin = ? AND (? IS NULL OR org_id = ?) LIMIT 1",
        )
        .get(asin, orgId ?? null, orgId ?? null) as CompetitorRow | undefined;
      return row ? mapCompetitor(row) : null;
    },

    getKeywordDetail(keywordId, date, orgId) {
      const keyword = this.getKeyword(keywordId, orgId);
      const snapshots = keyword
        ? this.listSnapshots({ orgId, keywordId, date })
        : [];
      const changes = keyword
        ? this.listDailyChanges({ orgId, date, keyword: keyword.keyword })
        : [];
      const alerts = keyword
        ? this.listAlerts({ orgId, date, keyword: keyword.keyword })
        : [];
      const serpSummaries = keyword
        ? this.listKeywordSerpSummaries({ keywordId, date })
        : [];
      return { keyword, snapshots, changes, alerts, serpSummaries };
    },

    getKeywordRankMatrix(organizationId, requestedDate) {
      return getKeywordRankMatrix(
        db,
        organizationId,
        requestedDate,
        this.listKeywords({ orgId: organizationId }),
      );
    },
  };
}
