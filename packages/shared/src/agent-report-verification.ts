import type {
  AgentConclusion, AgentEvidenceRecord, AgentEvidenceRef, AgentRunOutput, AgentToolCall,
} from "./types-agent.js";
import { normalizeAmazonMarketplaceHost } from "./amazon-url.js";
import { isCausalAssertionText } from "./quality-metrics-engine.js";

export interface AgentVerificationContext {
  runId?: number;
  scope?: {
    marketplace?: string;
    categoryId?: number;
    keywordId?: number;
    asins?: string[];
    from?: string;
    to?: string;
  };
  now?: string;
  maxAgeHours?: number;
  requestInput?: string;
  reviewSourceType?: "synthetic" | "authorized_import";
}

export type AgentVerificationIssueCode =
  | "legacy_report" | "missing_reference" | "ambiguous_reference"
  | "missing_record" | "scope_mismatch" | "date_mismatch"
  | "value_mismatch" | "currency_mismatch" | "missing_currency" | "missing_facts"
  | "unstructured_number" | "stale_evidence" | "unsupported_action" | "missing_review_text"
  | "missing_action_evidence" | "quote_mismatch" | "causal_claim_as_fact";

export interface AgentReportVerification {
  valid: boolean;
  issueCount: number;
  issues: Array<{ code: AgentVerificationIssueCode; conclusionIndex: number | null }>;
  citationCount: number;
  validCitationCount: number;
  factCount: number;
  verifiedFactCount: number;
  output: AgentRunOutput;
}

/** Shared by the API gate and offline/live evaluation. No model adjudication. */
export function verifyAgentReportEvidence(
  output: AgentRunOutput,
  toolCalls: readonly AgentToolCall[],
  context: AgentVerificationContext = {},
): AgentReportVerification {
  const registry = new Map<string, { ref: AgentEvidenceRef; record?: AgentEvidenceRecord; call: AgentToolCall } | null>();
  for (const call of toolCalls) {
    if (call.status !== "completed" || !call.result
      || (context.runId !== undefined && call.runId !== context.runId)) continue;
    for (const ref of call.result.evidenceRefs) {
      const record = call.result.evidenceRecords?.find((item) => key(item.reference) === key(ref));
      const existing = registry.get(key(ref));
      if (registry.has(key(ref)) && (!existing
        || JSON.stringify(existing.ref) !== JSON.stringify(ref)
        || JSON.stringify(existing.record) !== JSON.stringify(record))) {
        registry.set(key(ref), null);
      } else {
        registry.set(key(ref), { ref, record, call });
      }
    }
  }

  const issues: AgentReportVerification["issues"] = [];
  const checkedAt = Date.parse(context.now ?? new Date().toISOString());
  let citationCount = 0;
  let validCitationCount = 0;
  let factCount = 0;
  let verifiedFactCount = 0;
  let stale = output.freshness.status !== "fresh";
  const conclusions: AgentConclusion[] = [];
  const issue = (code: AgentVerificationIssueCode, conclusionIndex: number | null) => {
    issues.push({ code, conclusionIndex });
  };

  for (const [index, conclusion] of output.conclusions.entries()) {
    const issueStart = issues.length;
    const resolvedRecords: AgentEvidenceRecord[] = [];
    const resolve = (refs: AgentEvidenceRef[]): AgentEvidenceRef[] => {
      if (refs.length === 0) issue("missing_reference", index);
      return [...new Map(refs.map((ref) => [key(ref), ref])).values()].flatMap((ref) => {
        citationCount += 1;
        const entry = registry.get(key(ref));
        if (!entry) {
          issue(entry === null ? "ambiguous_reference" : "missing_reference", index);
          return [];
        }
        if (!entry.record) {
          issue("missing_record", index);
          return [];
        }
        const scopeIssue = checkScope(conclusion, entry.record, context);
        if (scopeIssue) {
          issue(scopeIssue, index);
          return [];
        }
        validCitationCount += 1;
        resolvedRecords.push(entry.record);
        const latest = Date.parse(entry.call.result!.freshness.checkedAt);
        const maxAgeHours = Math.min(output.freshness.maxAgeHours,
          entry.call.result!.freshness.maxAgeHours, context.maxAgeHours ?? Infinity);
        const peerRecords = entry.call.result!.evidenceRecords!.filter((item) =>
          item.recordType === entry.record!.recordType && item.marketplace === entry.record!.marketplace
          && item.asin === entry.record!.asin && item.categoryId === entry.record!.categoryId
          && item.keywordId === entry.record!.keywordId);
        const newestEvidenceAt = Math.max(...peerRecords.map((item) => {
          const observedAt = item.reference.observedAt;
          return Date.parse(item.recordType === "review_document" || item.recordType === "review_voc_insight" ? observedAt ?? ""
            : observedAt?.slice(0, 10) === item.date ? observedAt : item.date ?? "");
        }));
        if (entry.call.result!.freshness.status !== "fresh"
          || !Number.isFinite(latest) || !Number.isFinite(newestEvidenceAt)
          || !Number.isFinite(maxAgeHours) || maxAgeHours <= 0
          || latest > checkedAt + 60_000 || newestEvidenceAt > checkedAt + 60_000
          || checkedAt - latest > maxAgeHours * 3_600_000
          || checkedAt - newestEvidenceAt > maxAgeHours * 3_600_000) stale = true;
        return [entry.ref];
      });
    };
    const evidenceRefs = resolve(conclusion.evidenceRefs);
    const snapshotRefs = resolve(conclusion.snapshotRefs);
    const facts = conclusion.facts ?? [];
    const textFacts = conclusion.textFacts ?? [];
    factCount += Math.max(1, facts.length + textFacts.length);
    if (output.schemaVersion !== 2 || !conclusion.kind) issue("legacy_report", index);
    if (facts.length + textFacts.length === 0) issue("missing_facts", index);
    let supportedFacts = 0;
    for (const fact of facts) {
      const record = resolvedRecords.find((item) => item.reference.id === fact.evidenceId);
      if (!record || !Number.isFinite(fact.value)
        || !Object.hasOwn(record.values, fact.field) || record.values[fact.field] !== fact.value) {
        issue("value_mismatch", index);
      } else if (isMoneyField(fact.field) && record.currency === null) {
        issue("missing_currency", index);
      } else if (fact.currency !== (isMoneyField(fact.field) ? record.currency : null)) {
        issue("currency_mismatch", index);
      } else {
        supportedFacts += 1;
      }
    }
    for (const fact of textFacts) {
      const record = resolvedRecords.find((item) => item.reference.id === fact.evidenceId);
      if (!record?.review || fact.quote.trim().length < 4 || fact.quote.length > 1000
        || ![record.review.title, record.review.content].some((text) => text.includes(fact.quote))) {
        issue("quote_mismatch", index);
      } else supportedFacts += 1;
    }
    const quotedNumbers = textFacts.flatMap((fact) => proseNumbers(fact.quote));
    if (proseNumbers(conclusion.text, conclusion.scope.categoryName).some((value) =>
      !facts.some((fact) => fact.value === value) && !quotedNumbers.includes(value))) {
      issue("unstructured_number", index);
    }
    const citesReviewDomain = resolvedRecords.some((item) =>
      item.recordType === "review_document" || item.recordType === "review_voc_insight");
    const citesBusinessDomain = resolvedRecords.some((item) =>
      item.recordType !== "review_document" && item.recordType !== "review_voc_insight");
    const claimsReviewToBusinessCause = citesReviewDomain && isCausalAssertionText(conclusion.text);
    if (conclusion.kind === "fact" && ((citesReviewDomain && citesBusinessDomain) || claimsReviewToBusinessCause)) {
      issue("causal_claim_as_fact", index);
    }
    if (issues.length !== issueStart) continue;
    verifiedFactCount += supportedFacts;
    const numericText = facts.map((fact) => {
      const record = resolvedRecords.find((item) => item.reference.id === fact.evidenceId)!;
      if (record.vocInsight) {
        const prefix = record.vocInsight.sourceType === "synthetic" ? "[合成数据] " : "";
        const kindLabel = record.vocInsight.documentType === "qa" ? "QA" : "Review";
        return `${prefix}${record.vocInsight.periodFrom}..${record.vocInsight.periodTo} ${record.marketplace} ${record.asin ?? ""} ${kindLabel} VOC(${record.vocInsight.issueCode}, 样本=${record.values.matchedDocumentCount}/${record.values.eligibleDocumentCount}, 趋势=${record.vocInsight.trend}) ${fact.field}=${fact.value}`;
      }
      return `${record.date} ${record.marketplace} ${record.asin ?? record.categoryName ?? ""} ${fact.field}=${fact.value}${fact.currency ? ` ${fact.currency}` : ""}`;
    });
    const text = [...numericText, ...textFacts.map((fact) => {
      const record = resolvedRecords.find((item) => item.reference.id === fact.evidenceId)!;
      return `${record.review!.sourceType === "synthetic" ? "[合成数据] " : ""}${record.date} ${record.marketplace} ${record.asin} 原文：“${fact.quote}”`;
    })].join("；");
    conclusions.push({
      ...conclusion, evidenceRefs, snapshotRefs,
      text: conclusion.kind === "hypothesis" ? `假设（待验证）：${conclusion.text}。观测：${text}` : text,
      confidence: conclusion.kind === "hypothesis" ? Math.min(conclusion.confidence, 0.49) : conclusion.confidence,
    });
  }

  if (stale) issue("stale_evidence", null);
  const hasVerifiedReviewEvidence = conclusions.some((item) =>
    Boolean(item.textFacts?.length)
    || (item.facts?.some((fact) =>
      [...item.evidenceRefs, ...item.snapshotRefs].some((ref) =>
        ref.id === fact.evidenceId && registry.get(key(ref))?.record?.recordType === "review_voc_insight",
      ),
    ) ?? false),
  );
  if (context.requestInput && /差评.*(?:归因|原因|主题|痛点)|(?:评论|review).*(?:正文|文本|内容|主题|情感|sentiment|themes?)|\bvoc\b|\bq\s*&?\s*a\b/iu.test(context.requestInput)
    && !hasVerifiedReviewEvidence) {
    issue("missing_review_text", null);
    conclusions.length = 0;
    verifiedFactCount = 0;
  }
  const hasFacts = conclusions.some((conclusion) => conclusion.kind === "fact");
  const actionEvidence = new Map(conclusions.filter((item) => item.kind === "fact")
    .flatMap((item) => [...item.evidenceRefs, ...item.snapshotRefs]
      .filter((ref) => item.facts?.some((fact) => fact.evidenceId === ref.id)
        || item.textFacts?.some((fact) => fact.evidenceId === ref.id)))
    .map((ref) => [key(ref), ref]));
  const recommendedActions = output.recommendedActions.map((action) => {
    const refs = [...new Map((action.evidenceRefs ?? []).map((ref) => [key(ref), ref])).values()];
    const evidenceRefs = refs.flatMap((ref) => {
      const verified = actionEvidence.get(key(ref));
      return verified ? [verified] : [];
    });
    if (action.type !== "recollect") {
      if (refs.length === 0 || evidenceRefs.length !== refs.length) issue("missing_action_evidence", null);
      const records = evidenceRefs.flatMap((ref) => registry.get(key(ref))?.record ?? []);
      if (records.some((record) => record.review?.sourceType === "synthetic" || record.vocInsight?.sourceType === "synthetic")) {
        issue("unsupported_action", null);
      }
      const asin = action.type === "monitor_asin" ? action.payload.asin : action.payload.relatedAsin;
      const categoryId = action.payload.relatedCategoryId;
      if ((typeof asin === "string" && !records.some((record) => record.asin === asin.toUpperCase()))
        || (typeof categoryId === "number" && !records.some((record) => record.categoryId === categoryId))) {
        issue("scope_mismatch", null);
      }
    }
    return { ...action, evidenceRefs };
  });
  for (const action of recommendedActions) {
    if (action.type === "recollect") continue;
    const boundIds = new Set(action.evidenceRefs.map((ref) => ref.id));
    const supportedValues = new Set(conclusions.filter((item) => item.kind === "fact")
      .flatMap((item) => [
        ...item.facts?.filter((fact) => boundIds.has(fact.evidenceId)).map((fact) => fact.value) ?? [],
        ...item.textFacts?.filter((fact) => boundIds.has(fact.evidenceId)).flatMap((fact) => proseNumbers(fact.quote)) ?? [],
      ]));
    const descriptions = [action.title, action.rationale,
      ...(action.type === "create_task" ? [action.payload.title, action.payload.description] : [])];
    if (descriptions.some((value) => typeof value === "string"
      && proseNumbers(value).some((number) => !supportedValues.has(number)))) {
      issue("unstructured_number", null);
    }
  }
  if (!hasFacts && output.recommendedActions.some((action) => action.type !== "recollect")) {
    issue("unsupported_action", null);
  }
  const valid = issues.length === 0;
  const warning = issues.some((item) => item.code === "missing_review_text")
    ? "证据不足：竞品评论正文尚未接入，不能据评论数量推断差评主题或原因。"
    : "引用校验未通过：存在未核验的来源、范围或数值，已阻止相关结论和行动。";
  const reportStatus = conclusions.length === 0 ? "insufficient_evidence"
    : !valid || !hasFacts || output.reportStatus !== "complete" ? "partial" : "complete";
  return {
    valid, issueCount: issues.length, issues, citationCount, validCitationCount, factCount, verifiedFactCount,
    output: {
      ...output, schemaVersion: 2, reportStatus,
      summary: conclusions.length > 0
        ? `已核验 ${verifiedFactCount} 项观测事实。${reportStatus === "partial" ? "证据不完整，请补充数据后复核。" : ""}`
        : valid ? "当前证据不足，未生成事实结论。" : warning,
      conclusions: conclusions.map((conclusion) => ({
        ...conclusion,
        confidence: stale ? Math.min(conclusion.confidence, 0.49) : conclusion.confidence,
      })),
      freshness: {
        ...output.freshness,
        status: stale && output.freshness.status === "fresh" ? "stale" : output.freshness.status,
        warnings: valid ? output.freshness.warnings : [...new Set([...output.freshness.warnings, warning])],
        dataGaps: valid ? output.freshness.dataGaps : [...new Set([...output.freshness.dataGaps, warning])],
      },
      riskNotes: valid ? output.riskNotes : [...new Set([...output.riskNotes, warning])],
      recommendedActions: valid && hasFacts && reportStatus === "complete" ? recommendedActions
        : recommendedActions.filter((action) => action.type === "recollect"),
    },
  };
}

function key(ref: AgentEvidenceRef): string {
  return `${ref.kind}\u0000${ref.id}`;
}

function proseNumbers(text: string, categoryName: string | null = null): number[] {
  const prose = text.replace(/\b[A-Z0-9]{10}\b/giu, "")
    .replaceAll(categoryName ?? "\u0000", "")
    .replace(/\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?/gu, "")
    .replace(/\bP[0-3]\b/gu, "");
  return (prose.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number);
}

function isMoneyField(field: string): boolean {
  return /price|couponValue/iu.test(field) && !/rate|pct|percent/iu.test(field);
}

function checkScope(
  conclusion: AgentConclusion,
  record: AgentEvidenceRecord,
  context: AgentVerificationContext,
): AgentVerificationIssueCode | null {
  const scope = conclusion.scope;
  if (!record.marketplace || !record.date) return "missing_record";
  if (record.review && record.review.sourceType !== (context.reviewSourceType ?? "authorized_import")) return "scope_mismatch";
  if (record.vocInsight && record.vocInsight.sourceType !== (context.reviewSourceType ?? "authorized_import")) return "scope_mismatch";
  const isReviewRecord = record.recordType === "review_document" || record.recordType === "review_voc_insight";
  if (!scope.marketplace || marketplace(scope.marketplace) !== marketplace(record.marketplace)
    || (scope.asin !== null && scope.asin !== record.asin)
    || (scope.categoryId !== null && (!isReviewRecord || record.categoryId !== null) && scope.categoryId !== record.categoryId)
    || (scope.categoryName !== null && (!isReviewRecord || record.categoryName !== null) && scope.categoryName !== record.categoryName)
    || (context.scope?.marketplace && marketplace(context.scope.marketplace) !== marketplace(record.marketplace))
    || (context.scope?.categoryId && record.categoryId !== null && context.scope.categoryId !== record.categoryId)
    || (context.scope?.keywordId && record.keywordId !== null && context.scope.keywordId !== record.keywordId)
    || (context.scope?.asins?.length && record.asin !== null && !context.scope.asins.includes(record.asin))) {
    return "scope_mismatch";
  }
  if (!scope.from || !scope.to || !validDate(scope.from) || !validDate(scope.to)
    || scope.from > scope.to || !validDate(record.date)
    || record.date < scope.from || record.date > scope.to
    || (record.vocInsight && (!validDate(record.vocInsight.periodFrom) || !validDate(record.vocInsight.periodTo)
      || record.vocInsight.periodFrom < scope.from || record.vocInsight.periodTo > scope.to
      || (context.scope?.from && record.vocInsight.periodFrom < context.scope.from)
      || (context.scope?.to && record.vocInsight.periodTo > context.scope.to)))
    || (context.scope?.from && record.date < context.scope.from)
    || (context.scope?.to && record.date > context.scope.to)) return "date_mismatch";
  return null;
}

function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/u.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

function marketplace(value: string): string {
  try {
    return normalizeAmazonMarketplaceHost(value);
  } catch {
    return value.trim().toLowerCase();
  }
}
