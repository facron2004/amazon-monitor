import { createHash } from "node:crypto";
import { z } from "zod";
import { REVIEW_EMBEDDING_SCHEMA_VERSION, type ReviewEmbeddingProfile } from "@amazon-monitor/shared";

export interface ReviewEmbeddingUsage { inputTokens: number | null; totalTokens: number | null }
export interface ReviewEmbeddingProvider {
  profile: ReviewEmbeddingProfile;
  usdPerMillionInputTokens: number | null;
  embed(inputs: string[], signal: AbortSignal): Promise<{ vectors: number[][]; usage: ReviewEmbeddingUsage }>;
}
export class ReviewEmbeddingError extends Error {
  constructor(readonly code: string, readonly retryable = false, readonly usage: ReviewEmbeddingUsage = { inputTokens: null, totalTokens: null }) {
    super(code);
  }
}
const configSchema = z.object({
  baseUrl: z.string().url().refine((value) => {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  }),
  apiKey: z.string().trim().min(1), model: z.string().trim().min(1).max(200),
  dimension: z.coerce.number().int().min(1).max(4096),
  usdPerMillionInputTokens: z.coerce.number().finite().min(0).nullable(),
});
const responseSchema = z.object({
  model: z.string(), data: z.array(z.object({ index: z.number().int().nonnegative(), embedding: z.array(z.number().finite()).min(1).max(4096) })),
});
function reportedUsage(value: unknown): ReviewEmbeddingUsage {
  const object = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const usage = object.usage && typeof object.usage === "object" ? object.usage as Record<string, unknown> : {};
  const known = (field: unknown) => typeof field === "number" && Number.isSafeInteger(field) && field >= 0 ? field : null;
  return { inputTokens: known(usage.prompt_tokens), totalTokens: known(usage.total_tokens) };
}

export function createOpenAICompatibleEmbeddingProvider(config: z.input<typeof configSchema>, transport: typeof fetch = fetch): ReviewEmbeddingProvider {
  const parsed = configSchema.parse(config);
  const baseUrl = parsed.baseUrl.replace(/\/+$/u, "");
  const profile: ReviewEmbeddingProfile = {
    providerId: `openai-compatible:${createHash("sha256").update(baseUrl).digest("hex").slice(0, 24)}`,
    model: parsed.model, dimension: parsed.dimension, schemaVersion: REVIEW_EMBEDDING_SCHEMA_VERSION,
  };
  return {
    profile, usdPerMillionInputTokens: parsed.usdPerMillionInputTokens,
    async embed(inputs, signal) {
      let response: Response;
      try {
        response = await transport(`${baseUrl}/embeddings`, { method: "POST", redirect: "error", signal,
          headers: { Authorization: `Bearer ${parsed.apiKey}`, "Content-Type": "application/json" },
          // Expected dimension is validated below; do not send a shortening option unsupported by older compatible models.
          body: JSON.stringify({ model: parsed.model, input: inputs, encoding_format: "float" }) });
      } catch { throw new ReviewEmbeddingError(signal.aborted ? "timeout_outcome_unknown" : "network_outcome_unknown"); }
      if (!response.ok) {
        await response.body?.cancel();
        throw new ReviewEmbeddingError(`http_${response.status}`, response.status === 429 || response.status >= 500);
      }
      let raw: unknown;
      try { raw = await response.json() as unknown; } catch { throw new ReviewEmbeddingError("invalid_response_outcome_unknown"); }
      const usage = reportedUsage(raw);
      const result = responseSchema.safeParse(raw);
      if (!result.success) throw new ReviewEmbeddingError("invalid_embedding_response", false, usage);
      if (result.data.model !== parsed.model) throw new ReviewEmbeddingError("embedding_model_mismatch", false, usage);
      const data = result.data.data;
      if (data.length !== inputs.length || new Set(data.map((item) => item.index)).size !== inputs.length
        || data.some((item) => item.index >= inputs.length || item.embedding.length !== parsed.dimension || !item.embedding.some((value) => value !== 0))) {
        throw new ReviewEmbeddingError("embedding_dimension_or_index_mismatch", false, usage);
      }
      return { vectors: data.sort((left, right) => left.index - right.index).map((item) => item.embedding), usage };
    },
  };
}

export function loadReviewEmbeddingProvider(env: NodeJS.ProcessEnv = process.env): { provider: ReviewEmbeddingProvider | null; reason: "disabled" | "invalid_configuration" | null } {
  if (env.REVIEW_EMBEDDING_ENABLED !== "true") return { provider: null, reason: "disabled" };
  try {
    const provider = createOpenAICompatibleEmbeddingProvider({ baseUrl: env.REVIEW_EMBEDDING_BASE_URL ?? "https://api.openai.com/v1",
      apiKey: env.REVIEW_EMBEDDING_API_KEY ?? "", model: env.REVIEW_EMBEDDING_MODEL ?? "", dimension: env.REVIEW_EMBEDDING_DIMENSION ?? "",
      usdPerMillionInputTokens: env.REVIEW_EMBEDDING_USD_PER_MILLION_INPUT_TOKENS?.trim() || null });
    return { provider, reason: null };
  } catch { return { provider: null, reason: "invalid_configuration" }; }
}
