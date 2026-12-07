import type { DatabaseSync } from "node:sqlite";
import { ensureColumn, readSchemaMetadata, writeSchemaMetadata } from "./migration-utils.js";

const snapshotTables = ["amazon_keyword_serp_snapshot", "amazon_bestseller_rank_snapshot"] as const;

/**
 * 标记「升级后已经做过一次全量规范化」。
 *
 * 全量规范化 UPDATE 会重写两张快照表的每一行（本项目 175MB 库上 1.7 万条
 * bestseller 快照 + 6.8k 条 SERP 快照，约 131ms），但它的目标只是老数据：
 * 升级前的行没有 data_source / sync_status，last_synced_at 为空，需要补默认值。
 * 两条写入快照的路径（category-snapshot-store / keyword-snapshot-store）在
 * 升级后都已经显式写入这三列，所以只需要在升级后跑一次全量，之后靠下面的
 * 廉价探针兜底。
 */
const snapshotProvenanceMarkerKey = "snapshot_provenance_normalized_v1";

export function migrateSnapshotProvenance(db: DatabaseSync): void {
  const alreadyNormalized = readSchemaMetadata(db, snapshotProvenanceMarkerKey) === "done";
  for (const table of snapshotTables) {
    ensureColumn(db, table, "data_source", "TEXT NOT NULL DEFAULT 'legacy'");
    ensureColumn(db, table, "last_synced_at", "TEXT");
    ensureColumn(db, table, "sync_status", "TEXT NOT NULL DEFAULT 'success'");
    if (!alreadyNormalized || needsProvenanceBackfill(db, table)) {
      normalizeSnapshotProvenance(db, table);
    }
  }
  if (!alreadyNormalized) {
    writeSchemaMetadata(db, snapshotProvenanceMarkerKey, "done");
  }
}

/**
 * 「还有没有需要规范化的行」探针。
 *
 * 只探 last_synced_at IS NULL：两张表都有 last_synced_at 索引
 * （idx_keyword_serp_synced_at / idx_bestseller_synced_at），这个探针是索引定位，
 * 约 0.01ms；而 data_source / sync_status 没有索引，同形态的探针实测要 55-70ms
 * （全表扫描宽表），比它要保护的那次 UPDATE 省不了多少。取值域上也是安全的：
 * 这两列都是 NOT NULL DEFAULT，唯一可能「不规范」的值只能由升级前的历史行产生，
 * 已经由上面的一次性全量规范化覆盖。
 */
function needsProvenanceBackfill(db: DatabaseSync, table: (typeof snapshotTables)[number]): boolean {
  const pending = db
    .prepare(`SELECT 1 AS pending FROM ${table} WHERE last_synced_at IS NULL LIMIT 1`)
    .get();
  return pending !== undefined;
}

function normalizeSnapshotProvenance(db: DatabaseSync, table: (typeof snapshotTables)[number]): void {
  db.exec(`
    UPDATE ${table}
    SET data_source = CASE WHEN TRIM(COALESCE(data_source, '')) = '' THEN 'legacy' ELSE data_source END,
        last_synced_at = COALESCE(last_synced_at, created_at),
        sync_status = CASE WHEN TRIM(COALESCE(sync_status, '')) = '' THEN 'success' ELSE sync_status END
  `);
}
