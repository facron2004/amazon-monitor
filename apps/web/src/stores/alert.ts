import { defineStore } from "pinia";
import type { AlertLog } from "@amazon-monitor/shared";
import { alertApi, type AlertPageFilters } from "../api-alerts";

export const useAlertStore = defineStore("alert", {
  state: () => ({
    alerts: [] as AlertLog[],
    alertsTotal: 0,
    alertsLimit: 50,
    alertsOffset: 0,
    alertsPageMode: false,
    alertStatusFilter: "",
    alertLevelFilter: "",
    alertTypeFilter: "",
    alertKeywordFilter: "",
    alertAsinFilter: "",
    updatingAlertIds: [] as number[]
  }),
  getters: {
    pendingAlerts: (state) => state.alerts.filter((item) => item.status === "pending"),
    highAlerts: (state) => state.alerts.filter((item) => ["critical", "high"].includes(item.alertLevel)),
    alertsPageCount: (state) => Math.max(1, Math.ceil(state.alertsTotal / state.alertsLimit))
  },
  actions: {
    async loadAlerts(date: string) {
      this.alertsPageMode = false;
      this.alerts = await alertApi.alerts(date);
      this.alertsTotal = this.alerts.length;
      this.alertsLimit = 200;
      this.alertsOffset = 0;
    },
    async loadAlertsPage(date: string) {
      this.alertsPageMode = true;
      const page = await alertApi.alertsPage(date, {
        status: this.alertStatusFilter,
        level: this.alertLevelFilter,
        alertType: this.alertTypeFilter,
        keyword: this.alertKeywordFilter,
        asin: this.alertAsinFilter,
        limit: this.alertsLimit,
        offset: this.alertsOffset
      });
      this.alerts = page.items;
      this.alertsTotal = page.total;
      this.alertsLimit = page.limit;
      this.alertsOffset = page.offset;
    },
    async applyAlertFilters(date: string, filters: Partial<Pick<AlertPageFilters, "status" | "level" | "alertType" | "keyword" | "asin">>) {
      if (filters.status !== undefined) this.alertStatusFilter = filters.status;
      if (filters.level !== undefined) this.alertLevelFilter = filters.level;
      if (filters.alertType !== undefined) this.alertTypeFilter = filters.alertType;
      if (filters.keyword !== undefined) this.alertKeywordFilter = filters.keyword;
      if (filters.asin !== undefined) this.alertAsinFilter = filters.asin;
      this.alertsOffset = 0;
      await this.loadAlertsPage(date);
    },
    async goToAlertsPage(date: string, page: number) {
      this.alertsOffset = Math.max(0, page - 1) * this.alertsLimit;
      await this.loadAlertsPage(date);
    },
    async updateAlert(alert: AlertLog, status: AlertLog["status"], date: string) {
      if (!alert.id || this.updatingAlertIds.includes(alert.id)) return;
      this.updatingAlertIds.push(alert.id);
      try {
        await alertApi.updateAlertStatus(alert.id, status);
        if (this.alertsPageMode) await this.loadAlertsPage(date);
        else await this.loadAlerts(date);
      } finally {
        this.updatingAlertIds = this.updatingAlertIds.filter((id) => id !== alert.id);
      }
    }
  }
});
