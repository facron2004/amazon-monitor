import {
  Agent,
  Runner,
  run,
  setTracingDisabled,
  tool,
  type Session,
} from "@openai/agents";
import { OpenAIProvider } from "@openai/agents-openai";
import { randomUUID } from "node:crypto";
import type {
  AgentFreshness,
  AgentRunOutput,
  AgentTaskType,
  AgentToolName,
} from "@amazon-monitor/shared";
import type {
  AgentExecutionContext,
  AgentRuntimePersistence,
  AgentToolBackend,
} from "./runtime-types.js";
import type { AgentRuntimeConfig } from "./config.js";
import { agentRunOutputSchema } from "./output-schema.js";
import { collectSdkModelUsage } from "./model-usage.js";
import { agentFreshnessToolInput, getAgentReviewContext } from "./review-context.js";
import { agentToolInputSchemas } from "./tool-schemas.js";
import {
  addAgentEvidence,
  buildEvidenceValidationFallback,
  UnsupportedAgentEvidenceReferenceError,
  validateAgentRunEvidence,
  type AgentEvidenceRegistry,
} from "./evidence-validation.js";
import {
  formatPlannedAgentEvidence,
  compactAgentToolEnvelope,
  planAgentToolCalls,
  extractAgentAsins,
  type PlannedAgentEvidence,
} from "./tool-planner.js";

export const agentToolDescriptions: Record<AgentToolName, string> = {
  get_category_snapshot: "Read bounded BSR category snapshots for a dated scope.",
  get_keyword_ranking: "Read bounded keyword SERP rankings for a dated scope.",
  get_asin_history: "Read combined category and keyword history for one ASIN.",
  compare_asins: "Compare evidence for two to ten ASINs.",
  compare_brand_matrix: "Compare bounded brand share snapshots in one category.",
  get_price_history: "Read bounded price history for one ASIN.",
  get_promotion_timeline: "Read coupon, deal, promotion, and price events for one ASIN.",
  get_review_growth: "Read dated review-count growth for one ASIN.",
  search_review_evidence: "Search imported competitor Review/QA text. Quote exact source passages in textFacts; synthetic sources are development evidence only.",
  analyze_review_insights: "Analyze traceable two-period Review/QA VOC issue sample counts and representative quotes for one to ten ASINs.",
  get_listing_change: "Read observed listing content change events for one ASIN.",
  check_data_freshness: "Check whether required datasets are fresh enough for conclusions.",
  find_rank_anomalies: "Find deterministic rank and BSR anomaly events.",
  find_new_product_breakouts: "Find deterministic new-entry and breakout events.",
  find_price_low: "Find the observed price low in bounded history.",
  find_review_anomalies: "Find deterministic review anomaly events.",
  find_brand_share_changes: "Find dated brand-share changes in one category.",
};

export interface AmazonAgentRunRequest {
  input: string;
  freshnessInput: Record<string, unknown>;
  context: AgentExecutionContext;
  taskType?: AgentTaskType;
  session?: Session;
}

export function classifyAgentTask(input: string): AgentTaskType {
  const normalized = input.toLowerCase();
  if (/巡检|patrol|daily check|每日检查/.test(normalized)) return "patrol";
  if (/报告|report|汇总|summary/.test(normalized)
    && !/^(?:请)?(?:调查|分析)|^(?:please\s+)?(?:investigat|analy[sz])/u.test(normalized)) return "report";
  if (/创建|发送|导出|监控|create|send|export|monitor/.test(normalized)) return "action";
  if (/调查|分析|异常|原因|为什么|哪些|差评|痛点|\bvoc\b|review.*(?:theme|sentiment|complaint)|investigat|analy[sz]e|why|anomal/.test(normalized)) {
    return "investigation";
  }
  return "query";
}

function createReadTool(
  name: AgentToolName,
  backend: AgentToolBackend,
  context: AgentExecutionContext,
  persistence: AgentRuntimePersistence,
  evidenceRegistry: AgentEvidenceRegistry,
) {
  return tool({
    name,
    description: agentToolDescriptions[name],
    parameters: agentToolInputSchemas[name],
    strict: true,
    timeoutMs: 30_000,
    execute: async (input) => {
      const envelope = await executeToolWithRetry(
        name,
        input as Record<string, unknown>,
        backend,
        context,
        persistence,
        evidenceRegistry,
      );
      return JSON.stringify(compactAgentToolEnvelope(envelope));
    },
  });
}

function createTools(
  backend: AgentToolBackend,
  context: AgentExecutionContext,
  persistence: AgentRuntimePersistence,
  allowedTools: ReadonlySet<AgentToolName> | undefined,
  evidenceRegistry: AgentEvidenceRegistry,
) {
  const tools = [
    createReadTool("get_category_snapshot", backend, context, persistence, evidenceRegistry),
    createReadTool("get_keyword_ranking", backend, context, persistence, evidenceRegistry),
    createReadTool("get_asin_history", backend, context, persistence, evidenceRegistry),
    createReadTool("compare_asins", backend, context, persistence, evidenceRegistry),
    createReadTool("compare_brand_matrix", backend, context, persistence, evidenceRegistry),
    createReadTool("get_price_history", backend, context, persistence, evidenceRegistry),
    createReadTool("get_promotion_timeline", backend, context, persistence, evidenceRegistry),
    createReadTool("get_review_growth", backend, context, persistence, evidenceRegistry),
    createReadTool("search_review_evidence", backend, context, persistence, evidenceRegistry),
    createReadTool("analyze_review_insights", backend, context, persistence, evidenceRegistry),
    createReadTool("get_listing_change", backend, context, persistence, evidenceRegistry),
    createReadTool("check_data_freshness", backend, context, persistence, evidenceRegistry),
    createReadTool("find_rank_anomalies", backend, context, persistence, evidenceRegistry),
    createReadTool("find_new_product_breakouts", backend, context, persistence, evidenceRegistry),
    createReadTool("find_price_low", backend, context, persistence, evidenceRegistry),
    createReadTool("find_review_anomalies", backend, context, persistence, evidenceRegistry),
    createReadTool("find_brand_share_changes", backend, context, persistence, evidenceRegistry),
  ];
  return allowedTools
    ? tools.filter((candidate) => allowedTools.has(candidate.name as AgentToolName))
    : tools;
}

export function applyFreshnessPolicy(
  output: AgentRunOutput,
  freshness: AgentFreshness,
): AgentRunOutput {
  if (freshness.status === "fresh") return { ...output, freshness };
  return {
    ...output,
    conclusions: output.conclusions.map((conclusion) => ({
      ...conclusion,
      confidence: Math.min(0.49, conclusion.confidence),
    })),
    freshness,
    riskNotes: [...new Set([
      ...output.riskNotes,
      "Evidence is not fresh enough for a deterministic conclusion or direct execution.",
    ])],
    recommendedActions: output.recommendedActions.filter(
      (action) => action.type === "recollect",
    ),
  };
}

export function mergeAgentFreshness(
  primary: AgentFreshness,
  evidence: PlannedAgentEvidence[],
): AgentFreshness {
  const all = [
    { toolName: "check_data_freshness", freshness: primary },
    ...evidence.map(({ toolName, envelope }) => ({
      toolName,
      freshness: envelope.freshness,
    })),
  ];
  const worst = all.reduce((current, candidate) =>
    freshnessSeverity(candidate.freshness.status) > freshnessSeverity(current.freshness.status)
      ? candidate
      : current,
  );
  const staleSources = [...new Set(all.flatMap(({ toolName, freshness }) => [
    ...freshness.staleSources,
    ...(freshness.status === "fresh" ? [] : [toolName]),
  ]))];
  const dataGaps = [...new Set(all.flatMap(({ freshness }) => freshness.dataGaps))];
  const warnings = [...new Set(all.flatMap(({ freshness }) => freshness.warnings))];
  return {
    ...worst.freshness,
    checkedAt: primary.checkedAt,
    maxAgeHours: Math.min(
      primary.maxAgeHours,
      ...evidence.map(({ envelope }) => envelope.freshness.maxAgeHours),
    ),
    oldestEvidenceAt: oldestEvidenceAt(all.map(({ freshness }) => freshness.oldestEvidenceAt)),
    staleSources,
    dataGaps,
    warnings,
  };
}

function freshnessSeverity(status: AgentFreshness["status"]): number {
  return status === "failed" ? 3 : status === "missing" ? 2 : status === "stale" ? 1 : 0;
}

function oldestEvidenceAt(values: Array<string | null>): string | null {
  return values
    .filter((value): value is string => value !== null)
    .sort((left, right) => Date.parse(left) - Date.parse(right))[0] ?? null;
}

export async function executeAmazonAgentRun(
  config: AgentRuntimeConfig,
  backend: AgentToolBackend,
  persistence: AgentRuntimePersistence,
  request: AmazonAgentRunRequest,
): Promise<AgentRunOutput> {
  if (!config.enabled) throw new Error("Agent SDK is disabled");
  request = { ...request, context: { ...request.context, ...getAgentReviewContext(request.freshnessInput) } };
  setTracingDisabled(config.tracingDisabled);
  const taskType = request.taskType ?? classifyAgentTask(request.input);
  persistence.appendEvent(request.context.runId, "planning.started", { taskType });
  persistence.appendEvent(request.context.runId, "plan.created", {
    taskType,
    steps: [
      "Check required data freshness",
      "Inspect bounded business evidence with read-only tools",
      "Validate citations and produce approval-gated recommendations",
    ],
  });
  persistence.appendEvent(request.context.runId, "freshness.started");
  const freshnessEnvelope = await executeToolWithRetry(
    "check_data_freshness",
    agentFreshnessToolInput(request.freshnessInput),
    backend,
    request.context,
    persistence,
  );
  persistence.appendEvent(request.context.runId, "freshness.completed", {
    status: freshnessEnvelope.freshness.status,
    dataGaps: freshnessEnvelope.dataGaps,
  });
  const plannedEvidence = await collectPlannedAgentEvidence(
    request.input,
    taskType,
    request.freshnessInput,
    backend,
    request.context,
    persistence,
  );
  const effectiveFreshness = mergeAgentFreshness(
    freshnessEnvelope.freshness,
    plannedEvidence,
  );
  persistence.appendEvent(request.context.runId, "freshness.effective", {
    status: effectiveFreshness.status,
    dataGaps: effectiveFreshness.dataGaps,
    staleSources: effectiveFreshness.staleSources,
  });
  const plannedToolNames = planAgentToolCalls(
    request.input,
    taskType,
    request.freshnessInput,
  ).map(({ toolName }) => toolName);
  const allowedTools = plannedToolNames.length > 0
    ? new Set(plannedToolNames)
    : undefined;
  const evidenceRegistry: AgentEvidenceRegistry = new Map();
  for (const { envelope } of plannedEvidence) {
    addAgentEvidence(evidenceRegistry, envelope.evidenceRefs.slice(0, 12));
  }
  const hasAsinInRequest = extractAgentAsins(request.input).length > 0;
  const hasScopedEvidence = plannedEvidence.some(({ envelope }) => envelope.evidenceRefs.length > 0);
  const hasKeywordScope = typeof request.freshnessInput.keywordId === "number"
    && Number.isInteger(request.freshnessInput.keywordId)
    && request.freshnessInput.keywordId > 0
    && typeof request.freshnessInput.marketplace === "string"
    && request.freshnessInput.marketplace.trim().length > 0;
  const requestsCategoryEvidence = /bsr|类目|价格|price|review|评论|coupon|deal|promotion|listing|竞品|比较|对比|趋势|变化|history|competitor|compare/iu
    .test(request.input);
  const isKeywordOnlyRequest = hasKeywordScope
    && /关键词|keyword|serp/iu.test(request.input)
    && !requestsCategoryEvidence;
  const missingAsinScope = hasAsinInRequest
    && !isKeywordOnlyRequest
    && !plannedToolNames.includes("search_review_evidence")
    && !plannedToolNames.includes("analyze_review_insights")
    && (typeof request.freshnessInput.categoryId !== "number"
      || typeof request.freshnessInput.marketplace !== "string"
      || request.freshnessInput.marketplace.trim().length === 0);
  if (missingAsinScope
    || ((effectiveFreshness.status === "missing" || effectiveFreshness.status === "failed")
      && !hasScopedEvidence)) {
    const output = buildInsufficientEvidenceOutput(effectiveFreshness, missingAsinScope);
    persistence.appendEvent(request.context.runId, "analysis.insufficient_evidence", {
      reason: missingAsinScope ? "missing_asin_scope" : "no_matching_evidence",
      dataGaps: output.freshness.dataGaps,
    });
    persistence.complete(request.context.runId, output);
    return output;
  }

  const models = [config.primaryModel, config.primaryModel, config.fallbackModel];
  let lastError: unknown;
  let evidenceRepairRequested = false;
  let evidenceRepairHint: string | undefined;
  const finishWithEvidenceFallback = (): AgentRunOutput => {
    const output = buildEvidenceValidationFallback(effectiveFreshness);
    persistence.appendEvent(request.context.runId, "evidence.validation_failed", {
      repairRequested: evidenceRepairRequested,
    });
    persistence.complete(request.context.runId, output);
    return output;
  };
  for (const [attempt, model] of models.entries()) {
    const callId = `model-${attempt + 1}`;
    try {
      const output = await runModel(
        model,
        config,
        backend,
        persistence,
        request,
        effectiveFreshness,
        plannedEvidence,
        allowedTools,
        evidenceRegistry,
        evidenceRepairHint,
        callId,
      );
      const guarded = applyFreshnessPolicy(output, effectiveFreshness);
      persistence.complete(request.context.runId, guarded);
      return guarded;
    } catch (error) {
      lastError = error;
      persistence.appendEvent(request.context.runId, "model.failed", {
        model,
        attempt: attempt + 1,
        callId,
        willRetry: attempt < models.length - 1
          && !(error instanceof UnsupportedAgentEvidenceReferenceError && evidenceRepairRequested),
      });
      if (error instanceof UnsupportedAgentEvidenceReferenceError) {
        if (!evidenceRepairRequested && attempt < models.length - 1) {
          evidenceRepairRequested = true;
          evidenceRepairHint = "The prior structured report cited references that were not returned by this run's tools. Recreate it using only exact kind and id pairs from the tool results. If those results do not support a factual conclusion, return an empty conclusions array and no recommended actions.";
          persistence.appendEvent(request.context.runId, "evidence.repair_requested");
          continue;
        }
        return finishWithEvidenceFallback();
      }
      if (evidenceRepairRequested) return finishWithEvidenceFallback();
    }
  }
  const message = lastError instanceof Error ? lastError.message : "Agent run failed";
  persistence.fail(request.context.runId, message);
  throw lastError;
}

function buildInsufficientEvidenceOutput(
  freshness: AgentFreshness,
  missingAsinScope: boolean,
): AgentRunOutput {
  const warning = missingAsinScope
    ? "ASIN 历史和竞品比较需要指定站点与类目，避免混合不同市场、币种或 BSR 类目。"
    : "当前请求范围没有匹配到可引用的数据快照。";
  return {
    summary: missingAsinScope
      ? "未生成 ASIN 分析：请补充站点和类目范围后重试。"
      : "未生成分析结论：当前请求范围没有可用证据。",
    conclusions: [],
    freshness: {
      ...freshness,
      status: "missing",
      staleSources: [...new Set([...freshness.staleSources, "requested_scope"])],
      dataGaps: [...new Set([...freshness.dataGaps, warning])],
      warnings: [...new Set([...freshness.warnings, warning])],
    },
    riskNotes: [warning],
    recommendedActions: [],
  };
}

export async function collectPlannedAgentEvidence(
  input: string,
  taskType: AgentTaskType,
  freshnessInput: Record<string, unknown>,
  backend: AgentToolBackend,
  context: AgentExecutionContext,
  persistence: AgentRuntimePersistence,
): Promise<PlannedAgentEvidence[]> {
  const evidence: PlannedAgentEvidence[] = [];
  for (const plan of planAgentToolCalls(input, taskType, freshnessInput)) {
    try {
      const envelope = await executeToolWithRetry(
        plan.toolName,
        plan.input,
        backend,
        context,
        persistence,
      );
      evidence.push({ toolName: plan.toolName, envelope });
    } catch (error) {
      persistence.appendEvent(context.runId, "planning.evidence_failed", {
        toolName: plan.toolName,
        errorMessage: safeErrorMessage(error),
      });
      if (context.signal?.aborted) throw error;
    }
  }
  return evidence;
}

export async function executeToolWithRetry(
  toolName: AgentToolName,
  input: Record<string, unknown>,
  backend: AgentToolBackend,
  context: AgentExecutionContext,
  persistence: AgentRuntimePersistence,
  evidenceRegistry?: AgentEvidenceRegistry,
) {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const callKey = `${context.runId}:${toolName}:${randomUUID()}`;
    persistence.appendEvent(context.runId, "tool.started", {
      callKey,
      toolName,
      arguments: input,
      attempt,
    });
    try {
      const envelope = await backend.execute(toolName, input, context);
      if (evidenceRegistry) addAgentEvidence(evidenceRegistry, envelope.evidenceRefs);
      persistence.appendEvent(context.runId, "tool.completed", {
        callKey,
        toolName,
        attempt,
        freshnessStatus: envelope.freshness.status,
        evidenceCount: envelope.evidenceRefs.length,
        result: envelope,
      });
      return envelope;
    } catch (error) {
      lastError = error;
      const transient = isTransientToolError(error);
      persistence.appendEvent(context.runId, "tool.failed", {
        callKey,
        toolName,
        attempt,
        errorMessage: safeErrorMessage(error),
        willRetry: transient && attempt === 1,
      });
      if (!transient || attempt === 2 || context.signal?.aborted) throw error;
    }
  }
  throw lastError;
}

function isTransientToolError(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "statusCode" in error) {
    const statusCode = Number(error.statusCode);
    if ([408, 425, 429].includes(statusCode) || statusCode >= 500) return true;
  }
  return /timeout|timed out|temporary|temporarily|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i
    .test(safeErrorMessage(error));
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "Tool call failed";
  return message.slice(0, 500);
}

async function runModel(
  model: string,
  config: AgentRuntimeConfig,
  backend: AgentToolBackend,
  persistence: AgentRuntimePersistence,
  request: AmazonAgentRunRequest,
  freshness: AgentFreshness,
  plannedEvidence: PlannedAgentEvidence[],
  allowedTools: ReadonlySet<AgentToolName> | undefined,
  evidenceRegistry: AgentEvidenceRegistry,
  evidenceRepairHint?: string,
  callId = "model-1",
): Promise<AgentRunOutput> {
  const reasoningEnabled = config.modelProvider?.reasoningEnabled ?? true;
  const agent = new Agent({
    name: "Amazon Operations Agent",
    model,
    modelSettings: reasoningEnabled
      ? {
          reasoning: { effort: config.reasoningEffort },
          text: { verbosity: "medium" },
          store: false,
        }
      : {},
    instructions: [
      "You are a single Amazon operations analysis agent.",
      "Use only the registered read-only tools. Never invent evidence.",
      "Every conclusion must cite evidenceRefs and snapshotRefs with an explicit scope; copy kind and id exactly from the current run's tool output.",
      "Use schemaVersion 2. Separate facts from hypotheses. Each conclusion needs numeric facts copied from evidenceRecords (evidenceId, field, value, currency), or textFacts with exact quotes from a review_document title/content. Include both arrays, empty when unused. Do not calculate unsupported derived values or population topic shares from retrieved passages. For review_voc_insight records, cite both matchedDocumentCount and eligibleDocumentCount as sample counts; never claim cross-domain causal attribution between review themes and BSR/price/sales changes as a fact—use kind hypothesis with confidence at most 0.49. Mark synthetic evidence as development data and propose no actions from it.",
      "A monetary fact needs an explicitly recorded currency. If currency is absent, state the gap and return a partial report instead of inferring a currency from the marketplace.",
      "Copy marketplace, ASIN, category and date scope from cited records. Never infer review themes from counts or claim causal conclusions from passages. Without supporting records return an empty conclusions array with reportStatus insufficient_evidence.",
      "Writing is proposal-only and always requires human approval.",
      "Each non-recollection action must cite its own evidenceRefs from verified factual conclusions. The bound records must match the action's target ASIN/category. Recollection may have an empty evidenceRefs array.",
      "Do not expose private chain-of-thought; provide only concise plan and status summaries.",
      "If freshness is not fresh, make only a recollection proposal and use confidence at most 0.49.",
      "Use the preflight evidence and call every relevant specialized tool for each requested dimension before finalizing.",
      "For example, combine category/new-product tools for breakout questions; history, keyword, price, promotion, and review tools for ASIN investigations; and the matching anomaly tool for anomaly questions.",
      "Only use tools exposed for this request; do not repeatedly call unrelated tools after the requested dimensions are covered.",
    ].join(" "),
    tools: createTools(backend, request.context, persistence, allowedTools, evidenceRegistry),
    outputType: agentRunOutputSchema,
  });
  persistence.appendEvent(request.context.runId, "model.started", {
    model, callId, provider: config.modelProvider?.baseURL ? "openai-compatible" : "openai",
  });
  const inputParts = [
    request.input,
    "",
    `Code-enforced freshness gate:\n${JSON.stringify(freshness)}`,
    "",
    `Deterministic preflight evidence (read-only):\n${formatPlannedAgentEvidence(plannedEvidence)}`,
    "",
    "Before final output, verify that each requested dimension has a corresponding evidence reference; if the gate is stale or missing, stop analysis and propose recollection only.",
  ];
  if (evidenceRepairHint) inputParts.push(`\nCitation repair request:\n${evidenceRepairHint}`);
  const input = inputParts.join("\n");
  const options = {
    stream: true as const,
    maxTurns: config.maxTurns,
    signal: request.context.signal,
    session: request.session,
  };
  const stream = config.modelProvider
    ? await new Runner({
        modelProvider: new OpenAIProvider({
          apiKey: config.modelProvider.apiKey,
          baseURL: config.modelProvider.baseURL,
          useResponses: config.modelProvider.useResponses,
          strictFeatureValidation: false,
        }),
        tracingDisabled: true,
      }).run(agent, input, options)
    : await run(agent, input, options);
  let usageComplete = false;
  let emittedResponses = 0;
  try {
    for await (const event of stream) {
      if ((stream.rawResponses?.length ?? 0) > emittedResponses) {
        emittedResponses = stream.rawResponses.length;
        const usage = collectSdkModelUsage(stream.rawResponses, false);
        if (usage) persistence.appendEvent(request.context.runId, "model.usage", { callId, model, usage });
      }
      if (event.type === "run_item_stream_event") {
        persistence.appendEvent(request.context.runId, "model.progress", {
          item: event.name,
        });
      } else if (event.type === "agent_updated_stream_event") {
        persistence.appendEvent(request.context.runId, "model.agent", {
          name: event.agent.name,
        });
      }
    }
    await stream.completed;
    usageComplete = !stream.error;
  } finally {
    const usage = collectSdkModelUsage(stream.rawResponses ?? [], usageComplete);
    if (usage) persistence.appendEvent(request.context.runId, "model.usage", { callId, model, usage });
  }
  if (stream.error) throw stream.error;
  if (!stream.finalOutput) throw new Error("Agent returned no structured output");
  const output = validateAgentRunEvidence(stream.finalOutput, evidenceRegistry);
  persistence.appendEvent(request.context.runId, "model.completed", { callId, model });
  return output;
}
