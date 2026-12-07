import type { StoreDatabase } from "./store-database.js";
import type { ReviewIssueAnnotation, ReviewIssueAnnotationSummary } from "@amazon-monitor/shared";
import type { Store } from "./types.js";
import { createReviewDocumentStore } from "./review-document-store.js";
import { buildWhere, whereEq, clampLimit, clampOffset, nowIso, withTransaction, jsonPropertySql } from "./sql-utils.js";

const columns = `a.id, a.org_id AS orgId, a.document_id AS documentId, a.document_content_hash AS documentContentHash,
  a.taxonomy_version AS taxonomyVersion, a.issue_code AS issueCode, a.polarity, a.evidence_quote AS evidenceQuote,
  a.confidence, a.labeling_method AS labelingMethod, a.model_id AS modelId, a.reviewed_by AS reviewedBy,
  a.revision, a.created_at AS createdAt`;
export const reviewLabelPriority = { rule: 1, model: 2, human: 3 } as const;

export function createReviewIssueStore(db: StoreDatabase): Pick<Store, "saveReviewIssueAnnotations" | "listReviewIssueAnnotations" | "getReviewIssueAnnotation"> {
  const documents = createReviewDocumentStore(db);
  return {
    saveReviewIssueAnnotations(input) {
      const result: ReviewIssueAnnotationSummary[] = [];
      withTransaction(db, () => {
        const document = documents.getReviewDocument(input.documentId, input.orgId);
        if (!document) throw Object.assign(new Error("Review document not found"), { statusCode: 404 });
        if (document.contentHash !== input.documentContentHash) throw Object.assign(new Error("Review content changed; reload before labeling"), { statusCode: 409 });
        if (input.labelingMethod === "human") {
          if (!input.reviewedBy || !db.prepare("SELECT id FROM users WHERE id = ? AND org_id = ? AND status = 'active'").get(input.reviewedBy, input.orgId)) {
            throw Object.assign(new Error("Reviewer must belong to the document organization"), { statusCode: 400 });
          }
        } else if (input.reviewedBy !== null) throw Object.assign(new Error("Only human annotations may have a reviewer"), { statusCode: 400 });
        if ((input.labelingMethod === "model") !== Boolean(input.modelId?.trim())) throw Object.assign(new Error("Model identity must match labeling method"), { statusCode: 400 });
        const { embedding: _embedding, ...archive } = document;
        for (const label of input.labels) {
          if (label.confidence !== null && (!Number.isFinite(label.confidence) || label.confidence < 0 || label.confidence > 1)) {
            throw Object.assign(new Error("Confidence must be null or a finite number between 0 and 1"), { statusCode: 400 });
          }
          if (!label.evidenceQuote.trim() || label.evidenceQuote.length > 1000
            || ![document.title, document.content].some((text) => text.includes(label.evidenceQuote))) {
            throw Object.assign(new Error("Evidence quote must be an exact substring of the current original text"), { statusCode: 400 });
          }
          const criteria = buildWhere(whereEq("a.org_id", input.orgId), whereEq("a.document_id", input.documentId),
            whereEq("a.document_content_hash", input.documentContentHash), whereEq("a.taxonomy_version", input.taxonomyVersion), whereEq("a.issue_code", label.issueCode));
          const versionCriteria = buildWhere({ clause: criteria.sql.replace(/^WHERE /u, ""), params: criteria.params },
            whereEq(jsonPropertySql(db, "a.archived_document_json", "sourceReference"), document.sourceReference),
            { clause: `${jsonPropertySql(db, "a.archived_document_json", "authorizationReference")} IS NOT DISTINCT FROM ?`, param: document.authorizationReference });
          const previous = db.prepare(`SELECT ${columns} FROM review_issue_annotations a ${versionCriteria.sql}
            ORDER BY CASE a.labeling_method WHEN 'human' THEN 3 WHEN 'model' THEN 2 ELSE 1 END DESC, a.id DESC LIMIT 1`)
            .get(...versionCriteria.params) as unknown as ReviewIssueAnnotationSummary | undefined;
          if (previous && (reviewLabelPriority[previous.labelingMethod] > reviewLabelPriority[input.labelingMethod]
            || (previous.labelingMethod === input.labelingMethod && previous.polarity === label.polarity
              && previous.evidenceQuote === label.evidenceQuote && previous.confidence === label.confidence
              && previous.modelId === input.modelId && previous.reviewedBy === input.reviewedBy))) {
            result.push(previous); continue;
          }
          const { revision } = db.prepare(`SELECT COALESCE(MAX(a.revision), 0) + 1 AS revision FROM review_issue_annotations a ${criteria.sql}`)
            .get(...criteria.params) as { revision: number };
          const inserted = db.prepare(`INSERT INTO review_issue_annotations
            (org_id, document_id, document_content_hash, taxonomy_version, issue_code, polarity, evidence_quote, confidence,
             labeling_method, model_id, reviewed_by, revision, archived_document_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(input.orgId, input.documentId, input.documentContentHash, input.taxonomyVersion, label.issueCode, label.polarity, label.evidenceQuote,
              label.confidence, input.labelingMethod, input.modelId, input.reviewedBy, revision, JSON.stringify(archive), nowIso());
          result.push(db.prepare(`SELECT ${columns} FROM review_issue_annotations a WHERE a.id = ? AND a.org_id = ?`)
            .get(Number(inserted.lastInsertRowid), input.orgId) as unknown as ReviewIssueAnnotationSummary);
        }
      });
      return result;
    },
    listReviewIssueAnnotations(filter) {
      const criteria = buildWhere(whereEq("a.org_id", filter.orgId), whereEq("a.document_id", filter.documentId), whereEq("a.taxonomy_version", filter.taxonomyVersion),
        filter.includeHistory ? null : { clause: `a.document_content_hash = d.content_hash
          AND ${jsonPropertySql(db, "a.archived_document_json", "sourceReference")} = d.source_reference
          AND ${jsonPropertySql(db, "a.archived_document_json", "authorizationReference")} IS NOT DISTINCT FROM d.authorization_reference` });
      const select = `SELECT ${columns}, ROW_NUMBER() OVER (
        PARTITION BY a.document_content_hash, a.taxonomy_version, a.issue_code
        ORDER BY CASE a.labeling_method WHEN 'human' THEN 3 WHEN 'model' THEN 2 ELSE 1 END DESC, a.id DESC) AS priority
        FROM review_issue_annotations a JOIN competitor_review_documents d ON d.id = a.document_id AND d.org_id = a.org_id ${criteria.sql}`;
      const rows = db.prepare(`SELECT * FROM (${select}) ${filter.includeHistory ? "" : "WHERE priority = 1"} ORDER BY id DESC LIMIT ? OFFSET ?`)
        .all(...criteria.params, clampLimit(filter.limit ?? 100, 1000), clampOffset(filter.offset)) as unknown as Array<ReviewIssueAnnotationSummary & { priority: number }>;
      return rows.map(({ priority: _priority, ...row }) => row);
    },
    getReviewIssueAnnotation(id, orgId) {
      const row = db.prepare(`SELECT ${columns}, a.archived_document_json AS archive FROM review_issue_annotations a WHERE a.id = ? AND a.org_id = ?`)
        .get(id, orgId) as unknown as (ReviewIssueAnnotationSummary & { archive: string }) | undefined;
      if (!row) return null;
      const { archive, ...annotation } = row;
      return { ...annotation, archivedDocument: JSON.parse(archive) as ReviewIssueAnnotation["archivedDocument"] };
    },
  };
}
