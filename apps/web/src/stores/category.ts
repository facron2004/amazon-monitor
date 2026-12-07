import { defineStore } from "pinia";
import type {
  BsrRankChange,
  BsrSnapshotQuality,
  CategoryMonitor,
  CategorySnapshotDiffResponse,
  CategorySignalLog,
  CompetitorActionInsight,
  CompetitorActivityEvent,
  ProductPriceHistory
} from "@amazon-monitor/shared";
import { categoryApi } from "../api-categories";
import { competitorApi } from "../api-competitors";
import type { CategoryDetail } from "../api-types";
import type { ActivityEventFilter } from "../types/category-activity";
import type { CategoryMonitorForm } from "../types/category-monitor";
import { loadCategoryDetailBundle, resolveCategoryDataDate } from "./category-data";
import { createResponseSequence } from "../utils/latest-response";
import {
  getActivityEventOptions,
  getBadBsrQuality,
  getCategoryBrandOptions,
  getCategoryIceTypeOptions,
  getFilteredActivityEvents,
  getPagedCategorySnapshots,
  getReviewGrowthEvents,
  getTopCategorySnapshots,
  type DealCouponFilter
} from "./category-selectors";

export type CategoryRankWindow = "all" | "top20" | "top50" | "top100";
export type DealCouponChoice = DealCouponFilter;

export const DEFAULT_BSR_PAGE_SIZE = 20;

/**
 * The compare-date selector re-issues the diff request on every change, so two
 * requests overlap whenever the operator clicks through periods. Only the newest
 * one may write `categoryDiff` / `categoryDiffError` / `categoryDiffLoading` —
 * the failure path used to be unguarded, so a stale request that errored nulled
 * a diff a newer request had already rendered successfully.
 */
const categoryDiffSequence = createResponseSequence();
/**
 * The categories tab reloads on every date change and on every category pick,
 * and each load is a chain of 2 + 7 requests. Without a guard the slowest chain
 * won, so switching dates rendered the previous date's BSR board (and left
 * `categoryDataDate` pointing at the old day, which the report panel then used).
 */
const categoryListSequence = createResponseSequence();
const categoryDetailSequence = createResponseSequence();

export const useCategoryStore = defineStore("category", {
  state: () => ({
    categories: [] as CategoryMonitor[],
    categorySignals: [] as CategorySignalLog[],
    bsrRankChanges: [] as BsrRankChange[],
    bsrQuality: [] as BsrSnapshotQuality[],
    actionInsights: [] as CompetitorActionInsight[],
    activityEvents: [] as CompetitorActivityEvent[],
    priceHistory: [] as ProductPriceHistory[],
    categoryProductQuery: "",
    categoryBrandFilter: "all",
    categoryRankWindow: "top100" as CategoryRankWindow,
    iceTypeFilter: "all",
    dealCouponFilter: "all" as DealCouponChoice,
    bsrTablePage: 1,
    bsrTablePageSize: DEFAULT_BSR_PAGE_SIZE,
    activityEventFilter: "all" as ActivityEventFilter,
    competitorPoolUpdatingAsin: null as string | null,
    categoryDataDate: "",
    categoryDetail: null as CategoryDetail | null,
    categoryDiff: null as CategorySnapshotDiffResponse | null,
    categoryDiffLoading: false,
    categoryDiffError: "",
    selectedCategoryId: null as number | null,
    categoryForm: {
      name: "",
      marketplace: "amazon.com",
      categoryUrl: "",
      categoryPath: "",
      crawlTopN: 100,
      status: "enabled" as "enabled" | "disabled"
    } as CategoryMonitorForm
  }),
  getters: {
    selectedCategory: (state) => state.categories.find((item) => item.id === state.selectedCategoryId) ?? null,
    categoryBrandOptions: (state) => getCategoryBrandOptions(state.categoryDetail),
    categoryIceTypeOptions: (state) => getCategoryIceTypeOptions(state.categoryDetail),
    topCategorySnapshots: (state) =>
      getTopCategorySnapshots({
        categoryDetail: state.categoryDetail,
        categoryProductQuery: state.categoryProductQuery,
        categoryBrandFilter: state.categoryBrandFilter,
        categoryRankWindow: state.categoryRankWindow,
        iceTypeFilter: state.iceTypeFilter,
        dealCouponFilter: state.dealCouponFilter
      }),
    pagedCategorySnapshots: (state) =>
      getPagedCategorySnapshots({
        categoryDetail: state.categoryDetail,
        categoryProductQuery: state.categoryProductQuery,
        categoryBrandFilter: state.categoryBrandFilter,
        categoryRankWindow: state.categoryRankWindow,
        iceTypeFilter: state.iceTypeFilter,
        dealCouponFilter: state.dealCouponFilter,
        page: state.bsrTablePage,
        pageSize: state.bsrTablePageSize
      }),
    filteredActivityEvents: (state) => getFilteredActivityEvents(state.activityEvents, state.activityEventFilter),
    reviewGrowthEvents: (state) => getReviewGrowthEvents(state.activityEvents),
    reviewGrowthAsinCount(): number {
      return this.reviewGrowthEvents.length;
    },
    totalReviewGrowth(): number {
      return this.reviewGrowthEvents.reduce((sum, item) => sum + (item.reviewCountChange ?? 0), 0);
    },
    maxReviewGrowth(): CompetitorActivityEvent | null {
      return this.reviewGrowthEvents[0] ?? null;
    },
    badBsrQuality: (state) => getBadBsrQuality(state.bsrQuality),
    visibleActionInsights: (state) => state.actionInsights,
    activityEventOptions: (state) => getActivityEventOptions(state.activityEvents),
    topBrandMatrix: (state) => state.categoryDetail?.brandMatrix ?? []
  },
  actions: {
    async loadCategories(date: string) {
      const token = categoryListSequence.begin();
      const categoryData = await categoryApi.categories();
      if (!categoryListSequence.isCurrent(token)) return;
      this.categories = categoryData;
      if (!this.selectedCategoryId && categoryData[0]) {
        this.selectedCategoryId = categoryData[0].id;
      }
      await this.loadCategoryDetail(date);
    },
    async loadCategoryDetail(date: string) {
      const token = categoryDetailSequence.begin();
      // Capture the category the requests are issued for: reading it again after
      // each await paired one category's snapshots with another's header.
      const categoryId = this.selectedCategoryId;
      const dataDate = await resolveCategoryDataDate(categoryId, date);
      if (!categoryDetailSequence.isCurrent(token)) return;
      this.categoryDataDate = dataDate;
      const bundle = await loadCategoryDetailBundle(categoryId, date, dataDate);
      if (!categoryDetailSequence.isCurrent(token)) return;
      this.categoryDetail = bundle.categoryDetail;
      this.categorySignals = bundle.categorySignals;
      this.bsrQuality = bundle.bsrQuality;
      this.bsrRankChanges = bundle.bsrRankChanges;
      this.actionInsights = bundle.actionInsights;
      this.activityEvents = bundle.activityEvents;
      this.priceHistory = bundle.priceHistory;
    },
    async loadCategoryDiff(compareDate: string) {
      // Claim the newest token first so an in-flight diff is invalidated even
      // when the selection is cleared (the early return below).
      const token = categoryDiffSequence.begin();
      const categoryId = this.selectedCategoryId;
      const date = this.categoryDataDate;
      if (!categoryId || !date || !compareDate) {
        this.categoryDiff = null;
        this.categoryDiffLoading = false;
        return;
      }
      this.categoryDiffLoading = true;
      this.categoryDiffError = "";
      try {
        const result = await categoryApi.categoryDiff(categoryId, date, compareDate);
        if (!categoryDiffSequence.isCurrent(token)) return;
        this.categoryDiff = result;
      } catch (error) {
        if (!categoryDiffSequence.isCurrent(token)) return;
        this.categoryDiff = null;
        this.categoryDiffError = error instanceof Error ? error.message : String(error);
      } finally {
        if (categoryDiffSequence.isCurrent(token)) this.categoryDiffLoading = false;
      }
    },
    async addCategoryCompetitor(asin: string) {
      if (!this.selectedCategoryId || !this.categoryDetail) {
        throw new Error("请先选择类目");
      }
      this.competitorPoolUpdatingAsin = asin;
      try {
        await competitorApi.addCategoryCompetitor(asin, this.selectedCategoryId);
        const snapshot = this.categoryDetail.snapshots.find((item) => item.asin === asin);
        if (snapshot) {
          snapshot.competitorPoolStatus = "active";
        }
      } finally {
        this.competitorPoolUpdatingAsin = null;
      }
    },
    setBsrTablePage(page: number) {
      this.bsrTablePage = Math.max(1, Math.floor(page));
    },
    setBsrTablePageSize(pageSize: number) {
      this.bsrTablePageSize = Math.max(1, Math.floor(pageSize));
      this.bsrTablePage = 1;
    },
    async createCategory(date: string) {
      if (!this.categoryForm.name.trim() || !this.categoryForm.categoryUrl.trim()) {
        throw new Error("类目名称和畅销榜链接必填");
      }
      const created = await categoryApi.createCategory({
        name: this.categoryForm.name,
        marketplace: this.categoryForm.marketplace,
        categoryUrl: this.categoryForm.categoryUrl,
        categoryPath: this.categoryForm.categoryPath || null,
        crawlTopN: this.categoryForm.crawlTopN,
        status: this.categoryForm.status
      });
      this.categoryForm.name = "";
      this.categoryForm.categoryUrl = "";
      this.categoryForm.categoryPath = "";
      this.selectedCategoryId = created.id;
      await this.loadCategories(date);
    },
    async toggleCategory(category: CategoryMonitor, date: string) {
      await categoryApi.updateCategory(category.id, {
        status: category.status === "enabled" ? "disabled" : "enabled"
      });
      await this.loadCategories(date);
    }
  }
});
