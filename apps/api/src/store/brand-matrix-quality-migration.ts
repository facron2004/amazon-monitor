import type { DatabaseSync } from "node:sqlite";

const COLUMNS: Array<{ name: string; ddl: string }> = [
  { name: "avg_price", ddl: "avg_price REAL" },
  { name: "avg_rating", ddl: "avg_rating REAL" },
  { name: "avg_review_count", ddl: "avg_review_count INTEGER" }
];

/**
 * Add the price/quality columns that the brand-matrix report dimensions need.
 *
 * Fresh databases get them from the CREATE TABLE in `schema/category-schema.ts`;
 * this guard upgrades existing files without depending on the shared migration
 * runner (which would couple the category store to global schema setup).
 */
export function ensureBrandMatrixQualityColumns(db: DatabaseSync): void {
  const existing = new Set(
    (db.prepare("PRAGMA table_info(amazon_brand_matrix_snapshot)").all() as Array<{ name: string }>).map(
      (row) => row.name
    )
  );
  for (const column of COLUMNS) {
    if (!existing.has(column.name)) {
      db.exec(`ALTER TABLE amazon_brand_matrix_snapshot ADD COLUMN ${column.ddl}`);
    }
  }
}
