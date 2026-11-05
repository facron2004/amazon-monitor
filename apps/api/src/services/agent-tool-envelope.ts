import type {
  AgentEvidenceRecord,
  AgentEvidenceRecordType,
  AgentFreshness,
  AgentToolEnvelope,
} from "@amazon-monitor/shared";

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringField(record: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
    if (typeof value === "number") return String(value);
  }
  return null;
}

function evidenceDate(record: Record<string, unknown>): string | null {
  return stringField(
    record,
    "snapshotDate",
    "date",
    "eventDate",
    "lastSyncedAt",
    "capturedAt",
    "createdAt",
  );
}

function observationTime(record: Record<string, unknown>): string | null {
  const date = evidenceDate(record);
  const captured = stringField(record, "lastSyncedAt", "capturedAt", "createdAt");
  // A later import time must not make an old business-date snapshot look fresh.
  if (captured && captured.slice(0, 10) === date?.slice(0, 10)) {
    const zoned = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u.test(captured)
      ? `${captured.replace(" ", "T")}Z` : captured;
    if (Number.isFinite(Date.parse(zoned))) return new Date(zoned).toISOString();
  }
  return date;
}

function freshnessFromRecords(
  records: unknown[],
  checkedAt: string,
  maxAgeHours: number,
): AgentFreshness {
  const dates = records
    .map(recordOf)
    .filter((record): record is Record<string, unknown> => record !== null)
    .map(observationTime)
    .filter((value): value is string => value !== null)
    .sort();
  const latest = dates.at(-1) ?? null;
  if (!latest) {
    return {
      status: "missing",
      checkedAt,
      maxAgeHours,
      oldestEvidenceAt: null,
      staleSources: [],
      dataGaps: ["No dated evidence matched the requested scope"],
      warnings: ["Collect fresh evidence before drawing a deterministic conclusion"],
    };
  }
  const timestamp = Date.parse(latest.length === 10 ? `${latest}T00:00:00.000Z` : latest);
  const ageHours = Number.isFinite(timestamp)
    ? (Date.parse(checkedAt) - timestamp) / 3_600_000
    : Number.POSITIVE_INFINITY;
  const stale = ageHours > maxAgeHours || ageHours < -1 / 60;
  return {
    status: stale ? "stale" : "fresh",
    checkedAt,
    maxAgeHours,
    oldestEvidenceAt: dates[0] ?? latest,
    staleSources: stale ? ["requested_scope"] : [],
    dataGaps: [],
    warnings: stale ? [`Latest evidence is older than ${maxAgeHours} hours`] : [],
  };
}

const recordTypes: Record<string, AgentEvidenceRecordType> = {
  get_category_snapshot: "category_snapshot",
  compare_asins: "category_snapshot",
  get_keyword_ranking: "keyword_snapshot",
  compare_brand_matrix: "brand_matrix",
  find_brand_share_changes: "brand_matrix",
  get_price_history: "price_history",
  get_review_growth: "price_history",
  find_price_low: "price_history",
  get_promotion_timeline: "activity_event",
  get_listing_change: "activity_event",
  find_rank_anomalies: "activity_event",
  find_new_product_breakouts: "activity_event",
  find_review_anomalies: "activity_event",
};

function evidenceRecords(source: string, records: unknown[]): AgentEvidenceRecord[] {
  return records.slice(0, 200).flatMap((value) => {
    const record = recordOf(value);
    if (!record) return [];
    const recordType = typeof record.recordType === "string"
      ? record.recordType as AgentEvidenceRecordType : recordTypes[source];
    if (!recordType) return [];
    const date = evidenceDate(record)?.slice(0, 10) ?? null;
    const marketplace = stringField(record, "marketplace");
    const asin = stringField(record, "asin");
    const identity = stringField(record, "id")
      ?? JSON.stringify([record.categoryId, record.keywordId, asin, record.brand, date]);
    const id = ["ev1", recordType, identity, marketplace ?? "", date ?? "", asin ?? "",
      record.categoryId ?? "", record.keywordId ?? ""]
      .map((part) => encodeURIComponent(String(part))).join(":");
    return [{
      reference: {
        kind: recordType,
        id,
        label: stringField(record, "title", "name", "asin", "brand") ?? `${recordType} ${identity}`,
        observedAt: observationTime(record),
      },
      recordType,
      recordId: identity,
      marketplace,
      asin,
      categoryId: typeof record.categoryId === "number" ? record.categoryId : null,
      categoryName: stringField(record, "categoryName"),
      keywordId: typeof record.keywordId === "number" ? record.keywordId : null,
      date,
      currency: stringField(record, "currency"),
      values: Object.fromEntries(Object.entries(record).sort(([left], [right]) => left.localeCompare(right)).filter((entry): entry is [string, number] =>
        typeof entry[1] === "number" && Number.isFinite(entry[1]) && !/(^id$|Id$)/u.test(entry[0]))),
    }];
  });
}

export function buildAgentToolEnvelope<T>(
  source: string,
  data: T,
  records: unknown[],
  maxAgeHours = 24,
): AgentToolEnvelope<T> {
  const checkedAt = new Date().toISOString();
  const freshness = freshnessFromRecords(records, checkedAt, maxAgeHours);
  const evidence = evidenceRecords(source, records);
  return {
    data,
    evidenceRefs: evidence.map((record) => record.reference),
    evidenceRecords: evidence,
    freshness,
    dataGaps: freshness.dataGaps,
    warnings: freshness.warnings,
  };
}
