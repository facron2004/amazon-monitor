import { z } from "zod";
import { reviewIssueCodes, type CompetitorReviewDocument, type ReviewIssueCode, type ReviewIssueLabel } from "@amazon-monitor/shared";

export const reviewIssueLabelSchema = z.object({
  issueCode: z.enum(reviewIssueCodes),
  polarity: z.enum(["complaint", "praise", "neutral", "unclear"]),
  evidenceQuote: z.string().min(1).max(1000),
  confidence: z.number().finite().min(0).max(1).nullable().default(null),
}).strict();
const modelOutputSchema = z.object({ labels: z.array(reviewIssueLabelSchema).max(8) }).strict()
  .refine((value) => new Set(value.labels.map((label) => label.issueCode)).size === value.labels.length, "One label per issue is required");

export interface ReviewIssueModelLabeler {
  modelId: string;
  // Third-party text is data. The labeler receives no Agent tools or permission to execute its contents.
  label(document: Readonly<CompetitorReviewDocument>, signal: AbortSignal): Promise<unknown>;
}

export function parseModelIssueLabels(output: unknown, document: CompetitorReviewDocument): ReviewIssueLabel[] {
  const { labels } = modelOutputSchema.parse(output);
  if (labels.some((label) => !label.evidenceQuote.trim() || ![document.title, document.content].some((text) => text.includes(label.evidenceQuote)))) {
    throw new Error("Model evidence must be an exact original-text substring");
  }
  return labels;
}

const patterns: Record<Exclude<ReviewIssueCode, "other">, RegExp> = {
  water_leak: /\bleak(?:s|ing|ed|age)?\b|漏水|渗水/giu,
  noise: /\b(?:nois(?:e|y)|loud)\b|噪音|太吵/giu,
  ice_quality: /\b(?:ice quality|ice tastes? bad|watery ice|soft ice|small ice|ice melts? quickly)\b|冰质|冰块太小|冰有异味/giu,
  cleaning: /\b(?:clean(?:ing)?|mold|mould)\b|清洁|清洗|发霉/giu,
  durability: /\b(?:broke|broken|breaks?|stopped working|failed|failure|durability)\b|损坏|坏了|故障/giu,
  shipping: /\b(?:shipping|delivery|packaging|damaged package)\b|物流|运输|包装/giu,
  setup: /\b(?:setup|set up|installation|install)\b|安装|设置/giu,
};
const polarityPriority = { complaint: 4, praise: 3, neutral: 2, unclear: 1 } as const;

export function labelReviewIssuesByRules(document: CompetitorReviewDocument): ReviewIssueLabel[] {
  const labels = new Map<ReviewIssueCode, ReviewIssueLabel>();
  for (const [field, text] of [["content", document.content], ["title", document.title]] as const) {
    for (const segment of text.matchAll(/[^.!?。！？\n]+[.!?。！？]*/gu)) {
      const sentence = segment[0].trim();
      for (const [code, pattern] of Object.entries(patterns) as Array<[Exclude<ReviewIssueCode, "other">, RegExp]>) {
        if (field === "title" && labels.has(code)) continue;
        for (const match of sentence.matchAll(pattern)) {
          const prefix = sentence.slice(0, match.index).split(/\b(?:but|however|yet)\b|但是|不过/iu).at(-1) ?? "";
          const suffix = sentence.slice(match.index + match[0].length);
          const negated = /\b(?:not|never|no|without|isn['’]t|doesn['’]t)(?:\s+\w+){0,3}\s*$/iu.test(prefix)
            && !/\bnot only\s*$/iu.test(prefix)
            || /(?:不再|没有|不会|并不|无)\s*$/u.test(prefix) || /^[- ]free\b/iu.test(suffix);
          const negative = /\b(?:leak\w*|broke\w*|broken|noisy|loud|difficult|hard|bad|poor|problem\w*|fail\w*|stopped|mold|mould|damaged)\b|漏水|渗水|噪音|太吵|困难|损坏|故障|发霉/iu.test(sentence);
          const positive = /\b(?:easy|excellent|love|great|good)\b|好用|方便|满意/u.test(sentence.toLowerCase());
          const polarity = document.documentType === "qa" ? "unclear" : negated ? "neutral" : /[?？]/u.test(sentence) ? "unclear"
            : positive && !negative ? "praise" : negative || (document.rating !== null && document.rating <= 3) ? "complaint" : "unclear";
          const start = Math.max(0, match.index - 200);
          const evidenceQuote = sentence.length > 1000 ? sentence.slice(start, start + 1000).trim() : sentence;
          const label: ReviewIssueLabel = { issueCode: code, polarity, evidenceQuote, confidence: null };
          const previous = labels.get(code);
          if (!previous || polarityPriority[label.polarity] > polarityPriority[previous.polarity]) labels.set(code, label);
        }
      }
    }
  }
  return [...labels.values()];
}
