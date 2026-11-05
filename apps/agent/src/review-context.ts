import { z } from "zod";

export const agentReviewOptionsSchema = z.object({
  reviewSourceType: z.enum(["synthetic", "authorized_import"]).optional(),
  reviewQueryEmbedding: z.object({
    query: z.string().trim().min(1).max(1000), model: z.string().trim().min(1).max(200),
    vector: z.array(z.number().finite()).min(1).max(4096).refine((value) => value.some((item) => item !== 0)),
  }).strict().optional(),
});

export function getAgentReviewContext(input: Record<string, unknown>) {
  return agentReviewOptionsSchema.parse(input);
}

export function agentFreshnessToolInput(input: Record<string, unknown>): Record<string, unknown> {
  const { reviewSourceType: _source, reviewQueryEmbedding: _embedding, ...toolInput } = input;
  return toolInput;
}
