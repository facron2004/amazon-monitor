import type {
  ProductDataFreshness,
  ProductReview,
  ReviewSentiment,
  ReviewVocIssue,
  ReviewVocSummary,
  ReviewVocTopic
} from "@amazon-monitor/shared";

const WINDOW_DAYS = 30;
const NEGATIVE_CLUSTER_MIN_COUNT = 3;
const NEGATIVE_CLUSTER_RATE = 0.35;

interface ReviewVocProduct {
  productId: number;
  orgId: number;
  sku: string;
  asin: string;
  marketplace: string;
  brand: string | null;
  productTitle: string;
}

const topicRules: Array<{ topic: string; terms: string[]; suggestion: string }> = [
  {
    topic: "quality",
    terms: ["broken", "defect", "defective", "stopped", "failed", "crack", "leak", "poor quality"],
    suggestion: "发起产品质量跟进任务，将近期的缺陷表述与客服工单对比。"
  },
  {
    topic: "noise",
    terms: ["noise", "noisy", "loud", "quiet"],
    suggestion: "在卖点和 A+ content 中说明噪音预期，并针对异常噪音投诉核查产品质检。"
  },
  {
    topic: "cleaning",
    terms: ["clean", "cleaning", "mold", "smell", "odor"],
    suggestion: "在 Listing 内容中补充清洁说明，并评估包装是否需要附带快速上手指南。"
  },
  {
    topic: "shipping",
    terms: ["shipping", "delivery", "arrived", "package", "damaged box"],
    suggestion: "先核查物流与包装证据，再判断是否为产品缺陷。"
  },
  {
    topic: "support",
    terms: ["support", "service", "warranty", "refund", "return"],
    suggestion: "复盘客服处理过程，并准备一套客服回复模板。"
  }
];

export function inferReviewSentiment(rating: number, title: string, body: string): ReviewSentiment {
  if (rating <= 2) return "negative";
  if (rating >= 4) return "positive";
  const text = normalizeText(`${title} ${body}`);
  if (["broken", "defect", "terrible", "bad", "return", "refund"].some((term) => text.includes(term))) {
    return "negative";
  }
  return "neutral";
}

export function normalizeReviewTopics(inputTopics: string[] | undefined, title: string, body: string): string[] {
  const explicitTopics = (inputTopics ?? []).map((topic) => normalizeTopic(topic)).filter(Boolean);
  const inferredTopics = inferTopics(title, body);
  return Array.from(new Set([...explicitTopics, ...inferredTopics])).slice(0, 8);
}

/**
 * Full-window aggregates. `recentReviews` is only a display sample; rates,
 * averages, and topics must come from the counts so a capped sample cannot
 * be mistaken for the whole window.
 */
export interface ReviewVocWindowStats {
  reviewCount: number;
  negativeCount: number;
  neutralCount: number;
  positiveCount: number;
  ratingSum: number;
  topTopics: ReviewVocTopic[];
  recentReviews: ProductReview[];
}

export function buildReviewVocSummary(input: {
  product: ReviewVocProduct;
  reviews?: ProductReview[];
  windowStats?: ReviewVocWindowStats;
  date?: string;
  freshness: ProductDataFreshness;
}): ReviewVocSummary {
  const stats = input.windowStats ?? statsFromReviews(input.reviews ?? []);
  const averageRating = stats.reviewCount > 0 ? round(stats.ratingSum / stats.reviewCount) : null;
  const topTopics = capTopics(stats.topTopics);
  const issues = buildIssues(stats.reviewCount, averageRating, stats.negativeCount, topTopics);
  const level = deriveLevel(issues);
  return {
    ...input.product,
    date: input.date ?? null,
    windowDays: WINDOW_DAYS,
    reviewCount: stats.reviewCount,
    negativeCount: stats.negativeCount,
    neutralCount: stats.neutralCount,
    positiveCount: stats.positiveCount,
    averageRating,
    negativeRate: stats.reviewCount > 0 ? round(stats.negativeCount / stats.reviewCount) : 0,
    level,
    topTopics,
    issues,
    recentReviews: stats.recentReviews.slice(0, 10),
    freshness: input.freshness
  };
}

function statsFromReviews(reviews: ProductReview[]): ReviewVocWindowStats {
  const counts = countSentiments(reviews);
  return {
    reviewCount: reviews.length,
    negativeCount: counts.negative,
    neutralCount: counts.neutral,
    positiveCount: counts.positive,
    ratingSum: reviews.reduce((sum, review) => sum + review.rating, 0),
    topTopics: buildTopics(reviews),
    recentReviews: reviews.slice(0, 10)
  };
}

function buildIssues(
  reviewCount: number,
  averageRating: number | null,
  negativeCount: number,
  topics: ReviewVocTopic[]
): ReviewVocIssue[] {
  if (reviewCount === 0) {
    return [dataGapIssue()];
  }
  const issues: ReviewVocIssue[] = [];
  const negativeRate = negativeCount / reviewCount;
  if (negativeCount >= NEGATIVE_CLUSTER_MIN_COUNT && negativeRate >= NEGATIVE_CLUSTER_RATE) {
    issues.push(negativeClusterIssue(negativeCount, negativeRate));
  }
  if (averageRating !== null && averageRating < 4 && reviewCount >= 3) {
    issues.push(lowRatingIssue(averageRating));
  }
  const topicIssue = buildTopicIssue(topics);
  if (topicIssue) issues.push(topicIssue);
  return issues;
}

function buildTopics(reviews: ProductReview[]): ReviewVocTopic[] {
  const topicMap = new Map<string, { mentionCount: number; negativeCount: number; sampleReviewIds: number[] }>();
  for (const review of reviews) {
    for (const topic of review.topics) {
      const value = topicMap.get(topic) ?? { mentionCount: 0, negativeCount: 0, sampleReviewIds: [] };
      value.mentionCount += 1;
      if (review.sentiment === "negative") value.negativeCount += 1;
      if (value.sampleReviewIds.length < 3) value.sampleReviewIds.push(review.id);
      topicMap.set(topic, value);
    }
  }
  return capTopics(Array.from(topicMap.entries()).map(([topic, value]) => ({ topic, ...value })));
}

function capTopics(topics: ReviewVocTopic[]): ReviewVocTopic[] {
  return [...topics]
    .sort((left, right) => right.negativeCount - left.negativeCount || right.mentionCount - left.mentionCount)
    .slice(0, 8);
}

function buildTopicIssue(topics: ReviewVocTopic[]): ReviewVocIssue | null {
  const topTopic = topics.find((topic) => topic.negativeCount >= 2);
  if (!topTopic) return null;
  const rule = topicRules.find((item) => item.topic === topTopic.topic);
  return {
    type: "topic_cluster",
    priority: topTopic.negativeCount >= 4 ? "P0" : "P1",
    label: `${topTopic.topic} 类投诉`,
    message: `${topTopic.negativeCount} 条差评提到 ${topTopic.topic} 相关问题。`,
    suggestion: rule?.suggestion ?? "创建 VOC 跟进任务，核实是否需要调整 Listing 内容或产品质量。",
    evidence: [`topic=${topTopic.topic}`, `negative_count=${topTopic.negativeCount}`, `mentions=${topTopic.mentionCount}`]
  };
}

function negativeClusterIssue(negativeCount: number, negativeRate: number): ReviewVocIssue {
  return {
    type: "negative_cluster",
    priority: negativeRate >= 0.5 ? "P0" : "P1",
    label: "差评聚集",
    message: `近 ${WINDOW_DAYS} 天有 ${negativeCount} 条差评（占比 ${Math.round(negativeRate * 100)}%），需要运营复核。`,
    suggestion: "复核近期差评，归纳根本原因，并为产品、Listing 或客服创建跟进任务。",
    evidence: [`negative_count=${negativeCount}`, `negative_rate=${Math.round(negativeRate * 100)}%`]
  };
}

function lowRatingIssue(averageRating: number): ReviewVocIssue {
  return {
    type: "low_rating",
    priority: averageRating < 3.5 ? "P0" : "P1",
    label: "近期评分偏低",
    message: `近期评论平均评分为 ${averageRating.toFixed(1)}。`,
    suggestion: "调整 Listing 承诺或客服话术前，先将近期 Review VOC 与产品指标对照。",
    evidence: [`average_rating=${averageRating.toFixed(1)}`]
  };
}

function dataGapIssue(): ReviewVocIssue {
  return {
    type: "data_gap",
    priority: "P2",
    label: "评论证据缺失",
    message: "暂无可用于 VOC 分析的近期评论。",
    suggestion: "在做出 VOC 决策前，先导入 Amazon 评论导出数据或采集到的评论证据。",
    evidence: ["review_count=0"]
  };
}

function deriveLevel(issues: ReviewVocIssue[]): "healthy" | "watch" | "risk" {
  if (issues.some((issue) => issue.priority === "P0")) return "risk";
  if (issues.some((issue) => issue.priority === "P1")) return "watch";
  if (issues.some((issue) => issue.type === "data_gap")) return "watch";
  return "healthy";
}

function inferTopics(title: string, body: string): string[] {
  const text = normalizeText(`${title} ${body}`);
  return topicRules
    .filter((rule) => rule.terms.some((term) => text.includes(term)))
    .map((rule) => rule.topic);
}

function normalizeTopic(topic: string): string {
  return topic.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function countSentiments(reviews: ProductReview[]): Record<ReviewSentiment, number> {
  return reviews.reduce<Record<ReviewSentiment, number>>((counts, review) => {
    counts[review.sentiment] += 1;
    return counts;
  }, { positive: 0, neutral: 0, negative: 0 });
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export { WINDOW_DAYS as reviewVocWindowDays };
