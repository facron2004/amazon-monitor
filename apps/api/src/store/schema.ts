import type { DatabaseSync } from "node:sqlite";
import { agentOsSchemaSql } from "../agent-os/schema.js";
import { adsSchemaSql } from "./schema/ads-schema.js";
import { agentSchemaSql } from "./schema/agent-schema.js";
import { aiSchemaSql } from "./schema/ai-schema.js";
import { categorySchemaSql } from "./schema/category-schema.js";
import { commerceStoreSchemaSql } from "./schema/commerce-store-schema.js";
import { dataSourceSchemaSql } from "./schema/data-source-schema.js";
import { identitySchemaSql } from "./schema/identity-schema.js";
import { insightSchemaSql } from "./schema/insight-schema.js";
import { inventorySchemaSql } from "./schema/inventory-schema.js";
import { keywordSchemaSql } from "./schema/keyword-schema.js";
import { metadataSchemaSql } from "./schema/metadata-schema.js";
import { monitorSchemaSql } from "./schema/monitor-schema.js";
import { notificationSchemaSql } from "./schema/notification-schema.js";
import { operationalSchemaSql } from "./schema/operational-schema.js";
import { productSchemaSql } from "./schema/product-schema.js";
import { profitSchemaSql } from "./schema/profit-schema.js";
import { promotionSchemaSql } from "./schema/promotion-schema.js";
import { ensureQueueDedupIndex, queueSchemaSql } from "./schema/queue-schema.js";
import { reportSchemaSql } from "./schema/report-schema.js";
import { reviewVocSchemaSql } from "./schema/review-voc-schema.js";
import { reviewDocumentSchemaSql } from "./schema/review-document-schema.js";
import { reviewIssueSchemaSql } from "./schema/review-issue-schema.js";
import { reviewEmbeddingSchemaSql } from "./schema/review-embedding-schema.js";
import { ruleSchemaSql } from "./schema/rule-schema.js";
import { workerSchemaSql } from "./schema/worker-schema.js";
import { workflowSchemaSql } from "./schema/workflow-schema.js";

const schemaSql = [
  monitorSchemaSql,
  categorySchemaSql,
  keywordSchemaSql,
  operationalSchemaSql,
  insightSchemaSql,
  notificationSchemaSql,
  identitySchemaSql,
  reviewDocumentSchemaSql,
  reviewIssueSchemaSql,
  reviewEmbeddingSchemaSql,
  commerceStoreSchemaSql,
  productSchemaSql,
  inventorySchemaSql,
  profitSchemaSql,
  reviewVocSchemaSql,
  ruleSchemaSql,
  dataSourceSchemaSql,
  adsSchemaSql,
  reportSchemaSql,
  workflowSchemaSql,
  agentOsSchemaSql,
  promotionSchemaSql,
  aiSchemaSql,
  agentSchemaSql,
  metadataSchemaSql,
  queueSchemaSql,
  workerSchemaSql
].join("\n");

export function createTables(db: DatabaseSync): void {
  db.exec(schemaSql);
  // 队列唯一索引要「先全表去重再建」，且形态没变时不该重跑（见 ensureQueueDedupIndex）。
  ensureQueueDedupIndex(db);
}
