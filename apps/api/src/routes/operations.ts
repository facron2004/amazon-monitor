import type { Express } from "express";
import type { Store } from "../store.js";
import { optionalNumber, optionalString } from "./http-utils.js";
import { requireSessionOrganizationId } from "./session-scope.js";
import { alertStatusSchema, paginationQuerySchema, validateBody, validateIdParam, validateQuery } from "./validation.js";

export function registerOperationRoutes(app: Express, store: Store): void {
  app.get("/api/alerts/page", (request, response) => {
    const query = validateQuery(paginationQuerySchema, request.query);
    const orgId = requireSessionOrganizationId(request);
    const filters = {
      orgId,
      date: optionalString(request.query.date),
      status: optionalString(request.query.status),
      level: optionalString(request.query.level),
      alertType: optionalString(request.query.alertType),
      keyword: optionalString(request.query.keyword),
      asin: optionalString(request.query.asin)
    };
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;
    response.json({
      items: store.listAlerts({ ...filters, limit, offset }),
      total: store.countAlerts(filters),
      limit,
      offset
    });
  });

  app.get("/api/alerts", (request, response) => {
    response.json(
      store.listAlerts({
        orgId: requireSessionOrganizationId(request),
        date: optionalString(request.query.date),
        status: optionalString(request.query.status),
        limit: optionalNumber(request.query.limit),
        offset: optionalNumber(request.query.offset)
      })
    );
  });

  app.patch("/api/alerts/:id/status", (request, response) => {
    const id = validateIdParam(request.params.id);
    const data = validateBody(alertStatusSchema, request.body);
    const result = store.updateAlertStatus(id, data.status ?? "viewed", requireSessionOrganizationId(request));
    if (!result) {
      response.status(404).json({ message: "alert not found" });
      return;
    }
    response.json(result);
  });

  app.get("/api/changes", (request, response) => {
    response.json(
      store.listDailyChanges({
        orgId: requireSessionOrganizationId(request),
        date: optionalString(request.query.date),
        keyword: optionalString(request.query.keyword)
      })
    );
  });

  app.get("/api/task-logs", (request, response) => {
    const query = validateQuery(paginationQuerySchema, request.query);
    response.json(store.listTaskLogs(query.limit ?? 50, query.offset ?? 0, requireSessionOrganizationId(request)));
  });

  app.get("/api/collect/jobs", (request, response) => {
    const query = validateQuery(paginationQuerySchema, request.query);
    response.json(store.listJobs(query.limit ?? 50, query.offset ?? 0, requireSessionOrganizationId(request)));
  });

  app.get("/api/collect/jobs/:id", (request, response) => {
    const id = validateIdParam(request.params.id);
    const job = store.getJobStatus(id, requireSessionOrganizationId(request));
    if (!job) {
      response.status(404).json({ message: "Job not found" });
      return;
    }
    response.json(job);
  });

  // Per-taskType freshness snapshot for the dashboard freshness badge.
  app.get("/api/collect/freshness", (request, response) => {
    response.json(store.getCollectionFreshness(requireSessionOrganizationId(request)));
  });

  // Aggregate queue health for the topbar "pending/processing" indicator.
  app.get("/api/collect/queue-stats", (request, response) => {
    response.json(store.getQueueStats(requireSessionOrganizationId(request)));
  });

  // Live health of the background collection Worker — last heart-beat,
  // uptime, and whether it has gone stale. Powers the topbar online dot.
  app.get("/api/collect/worker-status", (_request, response) => {
    response.json(store.getWorkerStatus());
  });
}
