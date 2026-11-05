import type { Express, Request } from "express";
import type { SessionContext } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { asyncHandler } from "./http-utils.js";
import { validateQuery } from "./validation.js";
import { buildDataCoverageReport, dataCoverageQuerySchema } from "../services/data-coverage-service.js";

export function registerDataQualityRoutes(app: Express, store: Store): void {
  app.get("/api/data-quality/coverage", asyncHandler(async (request: Request, response) => {
    const context = (request as Request & { sessionContext?: SessionContext }).sessionContext;
    if (!context) throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
    const query = validateQuery(dataCoverageQuerySchema, { ...request.query,
      asins: typeof request.query.asins === "string" ? request.query.asins.split(",") : request.query.asins });
    response.json(buildDataCoverageReport(store, { ...query, orgId: context.organization.id }));
  }));
}
