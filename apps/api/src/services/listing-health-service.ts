import type { ListingHealthIssue, ListingHealthScore } from "@amazon-monitor/shared";

interface ListingHealthInput {
  title: string;
  bulletPoints: string[];
  imageUrls: string[];
  coreKeywords: string[];
  reviewHighlights: string[];
  qaGaps: string[];
}

export function scoreListingHealth(input: ListingHealthInput): ListingHealthScore {
  const issues = [
    checkTitleKeywords(input.title, input.coreKeywords),
    checkTitleLength(input.title),
    checkTitleRepetition(input.title),
    checkImageCoverage(input.imageUrls),
    checkBulletCount(input.bulletPoints),
    checkReviewCoverage(input.title, input.bulletPoints, input.reviewHighlights),
    checkQaGaps(input.qaGaps)
  ].filter((issue): issue is ListingHealthIssue => issue !== null);
  const score = clampScore(100 - issues.reduce((sum, issue) => sum + issue.scoreImpact, 0));
  const strengths = buildStrengths(input, issues);
  return {
    score,
    level: score < 70 ? "risk" : score < 85 ? "watch" : "healthy",
    issues,
    strengths,
    suggestions: Array.from(new Set(issues.map((issue) => issue.suggestion))).slice(0, 5)
  };
}

function checkTitleKeywords(title: string, coreKeywords: string[]): ListingHealthIssue | null {
  const keywords = normalizeList(coreKeywords);
  if (keywords.length === 0) {
    return {
      key: "title_core_keywords_missing_input",
      label: "标题关键词依据",
      level: "warning",
      scoreImpact: 8,
      message: "未提供用于标题覆盖度检查的核心关键词。",
      suggestion: "在批准标题优化前先补充核心关键词。"
    };
  }
  const normalizedTitle = normalizeText(title);
  const covered = keywords.filter((keyword) => normalizedTitle.includes(keyword));
  if (covered.length === 0) {
    return {
      key: "title_core_keywords_missing",
      label: "标题关键词覆盖度",
      level: "fail",
      scoreImpact: 18,
      message: "标题未覆盖任何已提供的核心关键词。",
      suggestion: "重写标题，自然地融入高优先级核心关键词。"
    };
  }
  if (covered.length / keywords.length < 0.5) {
    return {
      key: "title_core_keywords_partial",
      label: "标题关键词覆盖度",
      level: "warning",
      scoreImpact: 8,
      message: `标题覆盖了 ${covered.length}/${keywords.length} 个已提供的核心关键词。`,
      suggestion: "在标题自然通顺的位置补充缺失的长尾关键词。"
    };
  }
  return null;
}

function checkTitleLength(title: string): ListingHealthIssue | null {
  const length = title.trim().length;
  if (length < 50) {
    return {
      key: "title_too_short",
      label: "标题长度",
      level: "warning",
      scoreImpact: 7,
      message: `标题仅 ${length} 个字符，偏短。`,
      suggestion: "扩充标题，补充主要产品类型、使用场景和差异化卖点。"
    };
  }
  if (length > 200) {
    return {
      key: "title_too_long",
      label: "标题长度",
      level: "warning",
      scoreImpact: 7,
      message: `标题达 ${length} 个字符，偏长。`,
      suggestion: "精简重复用词，保留最重要的关键词和卖点短语。"
    };
  }
  return null;
}

function checkTitleRepetition(title: string): ListingHealthIssue | null {
  const words = normalizeText(title).split(/\s+/).filter((word) => word.length >= 4);
  const counts = new Map<string, number>();
  for (const word of words) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const repeated = Array.from(counts.entries()).filter(([, count]) => count >= 4).map(([word]) => word);
  if (repeated.length === 0) return null;
  return {
    key: "title_keyword_stuffing",
    label: "标题重复度",
    level: "warning",
    scoreImpact: 10,
    message: `标题中以下词重复过多：${repeated.join(", ")}。`,
    suggestion: "去除关键词堆砌，保持标题对买家可读。"
  };
}

function checkImageCoverage(imageUrls: string[]): ListingHealthIssue | null {
  const count = imageUrls.filter((url) => url.trim()).length;
  if (count === 0) {
    return {
      key: "images_missing",
      label: "主图依据",
      level: "fail",
      scoreImpact: 18,
      message: "未提供 Listing 图片。",
      suggestion: "在批准 Listing 变更前先补充主图和辅助图片 URL。"
    };
  }
  if (count < 5) {
    return {
      key: "images_few",
      label: "图片覆盖度",
      level: "warning",
      scoreImpact: 8,
      message: `仅提供了 ${count} 个 Listing 图片 URL。`,
      suggestion: "补充卖点图、场景图、对比图和使用步骤图。"
    };
  }
  return null;
}

function checkBulletCount(bulletPoints: string[]): ListingHealthIssue | null {
  const count = bulletPoints.filter((bullet) => bullet.trim()).length;
  if (count < 3) {
    return {
      key: "bullets_missing",
      label: "五点描述覆盖度",
      level: "fail",
      scoreImpact: 18,
      message: `仅提供了 ${count} 条卖点。`,
      suggestion: "撰写至少 5 条卖点，覆盖功能、场景、痛点和规格。"
    };
  }
  if (count < 5) {
    return {
      key: "bullets_few",
      label: "五点描述覆盖度",
      level: "warning",
      scoreImpact: 9,
      message: `仅提供了 ${count} 条卖点。`,
      suggestion: "发布变更前先补齐五点描述。"
    };
  }
  return null;
}

function checkReviewCoverage(title: string, bulletPoints: string[], reviewHighlights: string[]): ListingHealthIssue | null {
  const highlights = normalizeList(reviewHighlights);
  if (highlights.length === 0) return null;
  const listingText = normalizeText([title, ...bulletPoints].join(" "));
  const covered = highlights.filter((highlight) => listingText.includes(highlight));
  if (covered.length > 0) return null;
  return {
    key: "review_voc_not_reflected",
    label: "评论 VOC 覆盖度",
    level: "warning",
    scoreImpact: 12,
    message: "已提供的评论要点未体现在标题或卖点中。",
    suggestion: "在卖点中使用买家评论语言，回应痛点和期望的收益。"
  };
}

function checkQaGaps(qaGaps: string[]): ListingHealthIssue | null {
  const count = qaGaps.filter((gap) => gap.trim()).length;
  if (count === 0) return null;
  return {
    key: "qa_gaps_open",
    label: "Q&A 缺口",
    level: count >= 3 ? "fail" : "warning",
    scoreImpact: count >= 3 ? 14 : 7,
    message: `有 ${count} 个未解决的买家 Q&A 问题。`,
    suggestion: "在卖点、A+ content 或 Q&A 流程中回应买家反复提出的问题。"
  };
}

function buildStrengths(input: ListingHealthInput, issues: ListingHealthIssue[]): string[] {
  const issueKeys = new Set(issues.map((issue) => issue.key));
  const strengths: string[] = [];
  if (!issueKeys.has("title_core_keywords_missing") && !issueKeys.has("title_core_keywords_partial")) {
    strengths.push("标题已覆盖所提供的核心关键词集。");
  }
  if (!issueKeys.has("bullets_missing") && !issueKeys.has("bullets_few")) {
    strengths.push("卖点数量已满足完整五点描述的审阅要求。");
  }
  if (input.imageUrls.length >= 5) {
    strengths.push("图片 URL 覆盖度足以支撑次级视觉审阅。");
  }
  return strengths.length ? strengths : ["Listing 需要更强的依据才能支撑优化决策。"];
}

function normalizeList(values: string[]): string[] {
  return values.map(normalizeText).filter(Boolean);
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, " ").replace(/\s+/g, " ").trim();
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}
