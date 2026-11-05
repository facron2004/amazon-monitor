import { describe, expect, it, vi } from "vitest";
import { createOpenAICompatibleEmbeddingProvider, loadReviewEmbeddingProvider } from "./review-embedding-provider.js";

const config = { baseUrl: "https://embedding.example/v1", apiKey: "synthetic-secret-never-log", model: "synthetic-test-model", dimension: 3, usdPerMillionInputTokens: null };
const body = { model: config.model, data: [{ index: 0, embedding: [1, 0, 0] }], usage: { prompt_tokens: 4, total_tokens: 4 } };
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

describe("OpenAI-compatible embedding adapter", () => {
  it("sends float input batches without unsupported dimension-shortening assumptions and restores response index order", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(response({ ...body, data: [{ index: 1, embedding: [0, 1, 0] }, body.data[0]] }));
    const provider = createOpenAICompatibleEmbeddingProvider(config, transport);
    const result = await provider.embed(["synthetic first", "synthetic second"], new AbortController().signal);
    expect(result.vectors).toEqual([[1, 0, 0], [0, 1, 0]]);
    const request = transport.mock.calls[0]!;
    expect(request[0]).toBe("https://embedding.example/v1/embeddings");
    expect(JSON.parse(request[1]!.body as string)).toEqual({ model: config.model, input: ["synthetic first", "synthetic second"], encoding_format: "float" });
    expect(request[1]!.redirect).toBe("error");
    expect(JSON.stringify(provider.profile)).not.toContain(config.apiKey);
    expect(result.usage).toEqual({ inputTokens: 4, totalTokens: 4 });
  });
  it("distinguishes missing usage from explicitly reported zero", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(response({ model: body.model, data: body.data }))
      .mockResolvedValueOnce(response({ ...body, usage: { prompt_tokens: 0, total_tokens: 0 } }));
    const provider = createOpenAICompatibleEmbeddingProvider(config, transport);
    expect((await provider.embed(["fixture"], new AbortController().signal)).usage).toEqual({ inputTokens: null, totalTokens: null });
    expect((await provider.embed(["fixture"], new AbortController().signal)).usage).toEqual({ inputTokens: 0, totalTokens: 0 });
  });
  it.each([
    { ...body, model: "wrong-version" }, { ...body, data: [{ index: 0, embedding: [1, 0] }] },
    { ...body, data: [{ index: 0, embedding: [0, 0, 0] }] }, { ...body, data: [{ index: 1, embedding: [1, 0, 0] }] },
    { ...body, data: [body.data[0], body.data[0]] }, { ...body, data: [{ index: 0, embedding: [null, 1, 0] }] },
  ])("rejects incompatible models, vectors, dimensions and response IDs", async (invalid) => {
    const provider = createOpenAICompatibleEmbeddingProvider(config, vi.fn<typeof fetch>().mockResolvedValue(response(invalid)));
    await expect(provider.embed(["fixture"], new AbortController().signal)).rejects.toMatchObject({ retryable: false });
  });
  it("sanitizes HTTP/network errors and retries only explicit transient statuses", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(response({ error: `server echoed ${config.apiKey}` }, 429))
      .mockResolvedValueOnce(response({ error: "unauthorized" }, 401)).mockRejectedValueOnce(new Error(`secret ${config.apiKey}`));
    const provider = createOpenAICompatibleEmbeddingProvider(config, transport);
    await expect(provider.embed(["fixture"], new AbortController().signal)).rejects.toMatchObject({ code: "http_429", retryable: true });
    await expect(provider.embed(["fixture"], new AbortController().signal)).rejects.toMatchObject({ code: "http_401", retryable: false });
    await expect(provider.embed(["fixture"], new AbortController().signal)).rejects.toMatchObject({ message: "network_outcome_unknown", retryable: false });
  });
  it("never reads credentials while disabled, rejects invalid enabled configuration and keeps empty rates unknown", () => {
    const env: NodeJS.ProcessEnv = { REVIEW_EMBEDDING_ENABLED: "false" };
    const keyRead = vi.fn(() => { throw new Error("should not read a key"); });
    Object.defineProperty(env, "REVIEW_EMBEDDING_API_KEY", { get: keyRead });
    expect(loadReviewEmbeddingProvider(env)).toEqual({ provider: null, reason: "disabled" }); expect(keyRead).not.toHaveBeenCalled();
    expect(loadReviewEmbeddingProvider({ REVIEW_EMBEDDING_ENABLED: "true" }).reason).toBe("invalid_configuration");
    const loaded = loadReviewEmbeddingProvider({ REVIEW_EMBEDDING_ENABLED: "true", REVIEW_EMBEDDING_API_KEY: "fixture-only", REVIEW_EMBEDDING_MODEL: "fixture", REVIEW_EMBEDDING_DIMENSION: "3", REVIEW_EMBEDDING_USD_PER_MILLION_INPUT_TOKENS: "" });
    expect(loaded.provider?.usdPerMillionInputTokens).toBeNull();
    expect(() => createOpenAICompatibleEmbeddingProvider({ ...config, baseUrl: "https://user:secret@example.com/v1" })).toThrow();
    expect(() => createOpenAICompatibleEmbeddingProvider({ ...config, baseUrl: "https://example.com/v1?api_key=secret" })).toThrow();
  });
});
