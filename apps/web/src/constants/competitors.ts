export type CompetitorSourceFilter = "all" | "keyword" | "category" | "hybrid" | "manual";
export type CompetitorTierFilter = "all" | "core" | "rising" | "activity" | "watch";

export const competitorSourceOptions: Array<{ value: CompetitorSourceFilter; label: string }> = [
  { value: "all", label: "全部来源" },
  { value: "category", label: "类目榜单" },
  { value: "keyword", label: "关键词" },
  { value: "hybrid", label: "混合" },
  { value: "manual", label: "手动添加" }
];

export const competitorTierOptions: Array<{ value: CompetitorTierFilter; label: string }> = [
  { value: "all", label: "全部分层" },
  { value: "core", label: "核心" },
  { value: "rising", label: "上升" },
  { value: "activity", label: "活动" },
  { value: "watch", label: "观察" }
];

export type CompetitorSortMode = "default" | "new_listing" | "assets" | "rank" | "reviews" | "price";

export const competitorSortOptions: Array<{ value: CompetitorSortMode; label: string }> = [
  { value: "default", label: "默认顺序" },
  { value: "new_listing", label: "新上架优先" },
  { value: "assets", label: "Listing 资产优先" },
  { value: "rank", label: "类目排名优先" },
  { value: "reviews", label: "评论数优先" },
  { value: "price", label: "价格从低到高" }
];
