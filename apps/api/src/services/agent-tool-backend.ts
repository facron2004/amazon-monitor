import { parseAgentToolInput, mergeAgentFreshness, type AgentExecutionContext, type AgentToolBackend } from "@amazon-monitor/agent";
import type { AgentToolEnvelope, AgentToolName, CompetitorReviewDocument } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { buildAgentToolEnvelope } from "./agent-tool-envelope.js";
import { ReviewInsightService } from "./review-insight-service.js";
import { ReviewRetrievalService } from "./review-retrieval-service.js";
import { buildReviewEvidenceEnvelope, buildReviewInsightEnvelope } from "./review-evidence-envelope.js";

const MAX_ROWS = 200;

function numberValue(input: Record<string, unknown>, key: string): number | undefined {
  return typeof input[key] === "number" ? input[key] : undefined;
}
function stringValue(input: Record<string, unknown>, key: string): string | undefined {
  return typeof input[key] === "string" ? input[key] : undefined;
}
function stringArray(input: Record<string, unknown>, key: string): string[] {
  const value = input[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export class StoreAgentToolBackend implements AgentToolBackend {
  constructor(private readonly store: Store) {}

  async execute(
    toolName: AgentToolName,
    rawInput: Record<string, unknown>,
    context: AgentExecutionContext,
  ): Promise<AgentToolEnvelope> {
    context.signal?.throwIfAborted();
    const input = parseAgentToolInput(toolName, rawInput);
    if (toolName === "search_review_evidence") {
      const query = stringValue(input, "query")!;
      const embedding = context.reviewQueryEmbedding?.query === query ? context.reviewQueryEmbedding : undefined;
      const result = await new ReviewRetrievalService(this.store).search({
        orgId: context.orgId, marketplace: stringValue(input, "marketplace")!, asins: stringArray(input, "asins"),
        sourceType: context.reviewSourceType ?? "authorized_import", query,
        from: stringValue(input, "from"), to: stringValue(input, "to"), maxRating: numberValue(input, "maxRating"),
        documentType: input.documentType === "qa" ? "qa" : input.documentType === "review" ? "review" : undefined,
        limit: numberValue(input, "limit"), mode: "hybrid", queryEmbedding: embedding,
      });
      context.signal?.throwIfAborted();
      return buildReviewEvidenceEnvelope(result.hits.map((hit) => hit.document), result, result.warnings, undefined,
        { from: stringValue(input, "from"), to: stringValue(input, "to") });
    }
    if (toolName === "analyze_review_insights") {
      const marketplace = stringValue(input, "marketplace")!;
      const asins = stringArray(input, "asins");
      const sourceType = context.reviewSourceType ?? "authorized_import";
      const latestDoc = this.store.listReviewDocuments({
        orgId: context.orgId,
        marketplace,
        asins,
        sourceType,
        limit: 1,
      })[0];
      const defaultTo = latestDoc?.reviewedAt ?? new Date().toISOString().slice(0, 10);
      const to = stringValue(input, "to") ?? defaultTo;
      const defaultFrom = new Date(Date.parse(to) - 6 * 86_400_000).toISOString().slice(0, 10);
      const rawFrom = stringValue(input, "from") ?? defaultFrom;
      const from = rawFrom <= to ? rawFrom : to;
      const result = await new ReviewInsightService(this.store).analyze({
        orgId: context.orgId,
        marketplace,
        asins,
        sourceType,
        from,
        to,
        maxRating: numberValue(input, "maxRating"),
      });
      context.signal?.throwIfAborted();
      const docIds = new Set<number>();
      for (const item of [...result.issues, ...result.qaIssues]) {
        for (const ev of [...item.current.evidence, ...item.previous.evidence]) {
          docIds.add(ev.documentId);
        }
      }
      const referencedDocs = [...docIds]
        .map((id) => this.store.getReviewDocument(id, context.orgId))
        .filter((doc): doc is CompetitorReviewDocument => doc !== null);
      const periodDocs = referencedDocs.length > 0
        ? referencedDocs
        : this.store.listReviewDocuments({
            orgId: context.orgId,
            marketplace,
            asins,
            sourceType,
            from,
            to,
            limit: 20,
          });
      return buildReviewInsightEnvelope(result, periodDocs);
    }
    if (toolName === "check_data_freshness" && stringArray(input, "datasets").includes("review_text")) {
      const rows = this.store.listReviewDocuments({ orgId: context.orgId, marketplace: stringValue(input, "marketplace"),
        asins: stringValue(input, "asin") ? [stringValue(input, "asin")!] : [], sourceType: context.reviewSourceType ?? "authorized_import",
        from: stringValue(input, "from"), to: stringValue(input, "to"), limit: 200 });
      const reviews = buildReviewEvidenceEnvelope(rows, { datasets: ["review_text"], recordCount: rows.length }, [], numberValue(input, "maxAgeHours"),
        { from: stringValue(input, "from"), to: stringValue(input, "to") });
      const otherDatasets = stringArray(input, "datasets").filter((dataset) => dataset !== "review_text");
      if (!otherDatasets.length) return reviews;
      const other = this.checkFreshness(context.orgId, { ...input, datasets: otherDatasets });
      const freshness = mergeAgentFreshness(other.freshness, [{ toolName: "search_review_evidence", envelope: reviews }]);
      return { ...other, data: { datasets: stringArray(input, "datasets"), records: [other.data, reviews.data] }, freshness,
        indexFreshness: reviews.indexFreshness, businessCoverage: reviews.businessCoverage,
        evidenceRefs: [...other.evidenceRefs, ...reviews.evidenceRefs], evidenceRecords: [...other.evidenceRecords ?? [], ...reviews.evidenceRecords ?? []],
        dataGaps: freshness.dataGaps, warnings: freshness.warnings };
    }
    const envelope = this.executeValidated(toolName, input, context.orgId);
    context.signal?.throwIfAborted();
    return envelope;
  }

  private executeValidated(
    toolName: AgentToolName,
    input: Record<string, unknown>,
    orgId: number,
  ): AgentToolEnvelope {
    const categoryId = numberValue(input, "categoryId");
    const keywordId = numberValue(input, "keywordId");
    const asin = stringValue(input, "asin");
    const marketplace = stringValue(input, "marketplace");
    const startDate = stringValue(input, "from");
    const endDate = stringValue(input, "to");

    switch (toolName) {
      case "get_category_snapshot": {
        const rows = this.store.listCategorySnapshots({
          orgId, categoryId, marketplace, startDate, endDate, limit: MAX_ROWS,
        });
        return buildAgentToolEnvelope(toolName, rows, rows);
      }
      case "search_review_evidence":
      case "analyze_review_insights":
        throw new Error("Review tools must execute through the scoped asynchronous path");
      case "get_keyword_ranking": {
        const rows = this.store.listSnapshots({
          orgId, keywordId, asin, marketplace, startDate, endDate, limit: MAX_ROWS,
        });
        return buildAgentToolEnvelope(toolName, rows, rows, 6);
      }
      case "get_asin_history": {
        const categoryRows = this.store.listCategorySnapshots({
          orgId, categoryId, asin, marketplace, startDate, endDate, limit: MAX_ROWS / 2,
        });
        const keywordRows = this.store.listSnapshots({
          orgId, asin, marketplace, startDate, endDate, limit: MAX_ROWS / 2,
        });
        return buildAgentToolEnvelope(
          toolName,
          { categorySnapshots: categoryRows, keywordSnapshots: keywordRows },
          [
            ...categoryRows.map((row) => ({ ...row, recordType: "category_snapshot" })),
            ...keywordRows.map((row) => ({ ...row, recordType: "keyword_snapshot" })),
          ],
          6,
        );
      }
      case "compare_asins": {
        const asins = stringArray(input, "asins");
        const rows = asins.flatMap((item) => this.store.listCategorySnapshots({
          orgId, categoryId, asin: item, marketplace, startDate, endDate,
          limit: Math.max(1, Math.floor(MAX_ROWS / asins.length)),
        }));
        return buildAgentToolEnvelope(toolName, rows, rows);
      }
      case "compare_brand_matrix":
      case "find_brand_share_changes": {
        const brands = stringArray(input, "brands");
        const rows = this.store.listBrandMatrix({
          orgId, categoryId, startDate, endDate, limit: MAX_ROWS,
        }).filter((row) => brands.length === 0 || brands.includes(row.brand));
        return buildAgentToolEnvelope(toolName, rows, rows);
      }
      case "get_price_history": {
        const rows = this.priceHistory(orgId, input);
        return buildAgentToolEnvelope(toolName, rows, rows, 3);
      }
      case "get_promotion_timeline": {
        const rows = this.activity(orgId, input).filter((row) =>
          /promotion|coupon|deal|price/i.test(row.eventType),
        );
        return buildAgentToolEnvelope(toolName, rows, rows, 3);
      }
      case "get_review_growth": {
        const history = this.priceHistory(orgId, input);
        const rows = history.map((row) => ({
          id: row.id,
          asin: row.asin,
          categoryId: row.categoryId,
          categoryName: row.categoryName,
          marketplace: row.marketplace,
          snapshotDate: row.snapshotDate,
          reviewCount: row.reviewCount,
          previousReviewCount: row.previousReviewCount,
          reviewCountChange: row.reviewCountChange,
        }));
        return buildAgentToolEnvelope(toolName, rows, history);
      }
      case "get_listing_change": {
        const rows = this.activity(orgId, input).filter((row) =>
          /listing|title|image|content/i.test(row.eventType),
        );
        return buildAgentToolEnvelope(toolName, rows, rows);
      }
      case "check_data_freshness":
        return this.checkFreshness(orgId, input);
      case "find_rank_anomalies": {
        const rows = this.activity(orgId, input).filter((row) =>
          /rank|bsr/i.test(row.eventType),
        );
        return buildAgentToolEnvelope(toolName, rows, rows, 6);
      }
      case "find_new_product_breakouts": {
        const rows = this.activity(orgId, input).filter((row) =>
          /new|breakout|entry/i.test(row.eventType),
        );
        return buildAgentToolEnvelope(toolName, rows, rows);
      }
      case "find_price_low": {
        const rows = this.priceHistory(orgId, input);
        const priced = rows.filter((row) => row.currentPrice !== null);
        const lowest = priced.reduce<typeof priced[number] | null>(
          (current, row) => current === null
            || (row.currentPrice ?? Infinity) < (current.currentPrice ?? Infinity)
            ? row
            : current,
          null,
        );
        return buildAgentToolEnvelope(toolName, { lowest, history: rows }, rows, 3);
      }
      case "find_review_anomalies": {
        const rows = this.activity(orgId, input).filter((row) =>
          /review/i.test(row.eventType),
        );
        return buildAgentToolEnvelope(toolName, rows, rows);
      }
    }
  }

  private priceHistory(orgId: number, input: Record<string, unknown>) {
    return this.store.listProductPriceHistory({
      orgId,
      categoryId: numberValue(input, "categoryId"),
      asin: stringValue(input, "asin"),
      marketplace: stringValue(input, "marketplace"),
      startDate: stringValue(input, "from"),
      endDate: stringValue(input, "to"),
      limit: MAX_ROWS,
    });
  }

  private activity(orgId: number, input: Record<string, unknown>) {
    return this.store.listCategoryActivityEvents({
      orgId,
      categoryId: numberValue(input, "categoryId"),
      asin: stringValue(input, "asin"),
      startDate: stringValue(input, "from"),
      endDate: stringValue(input, "to"),
      limit: MAX_ROWS,
    });
  }

  private checkFreshness(
    orgId: number,
    input: Record<string, unknown>,
  ): AgentToolEnvelope {
    const datasets = stringArray(input, "datasets");
    const records: unknown[] = [];
    for (const dataset of datasets) {
      if (dataset === "keyword") {
        records.push(...this.store.listSnapshots({
          orgId,
          keywordId: numberValue(input, "keywordId"),
          asin: stringValue(input, "asin"),
          marketplace: stringValue(input, "marketplace"),
          limit: 20,
        }).map((row) => ({ ...row, recordType: "keyword_snapshot" })));
        continue;
      }
      if (dataset === "price" || dataset === "review") {
        records.push(...this.priceHistory(orgId, input).map((row) => ({ ...row, recordType: "price_history" })));
        continue;
      }
      if (dataset === "promotion" || dataset === "listing") {
        records.push(...this.activity(orgId, input).map((row) => ({ ...row, recordType: "activity_event" })));
        continue;
      }
      records.push(...this.store.listCategorySnapshots({
        orgId,
        categoryId: numberValue(input, "categoryId"),
        asin: stringValue(input, "asin"),
        marketplace: stringValue(input, "marketplace"),
        limit: 20,
      }).map((row) => ({ ...row, recordType: "category_snapshot" })));
    }
    const boundedRecords = records.slice(0, MAX_ROWS);
    return buildAgentToolEnvelope(
      "check_data_freshness",
      { datasets, recordCount: boundedRecords.length },
      boundedRecords,
      numberValue(input, "maxAgeHours") ?? 24,
    );
  }
}
