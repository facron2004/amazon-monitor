import type { ReviewDocumentInput } from "@amazon-monitor/shared";

// Authored synthetic labels and orthogonal topic vectors. This is not a real Embedding model benchmark.
const topics = [
  ["leak", "The lid leaks when tilted.", ["leaks lid", "seal dripping", "liquid escaping", "瓶盖漏水", "bottle does not seal", "tilted container spill"]],
  ["handle", "The carrying handle snapped during use.", ["handle snapped", "broken grip", "carrying strap failure", "把手断裂", "cannot carry bottle", "detached handle"]],
  ["odor", "The bottle smells like plastic after washing.", ["plastic smells", "chemical odor", "unpleasant scent", "塑料异味", "smelly bottle", "washing did not remove odor"]],
  ["heat", "The bottle loses heat within an hour.", ["loses heat", "poor insulation", "drink gets cold", "保温失效", "temperature retention", "coffee cools quickly"]],
  ["rust", "Rust spots appeared inside the steel bottle.", ["rust spots", "metal corrosion", "brown interior marks", "内壁生锈", "steel surface damage", "oxidized interior"]],
  ["weight", "The bottle is too heavy to carry comfortably.", ["too heavy", "excessive weight", "difficult to carry", "瓶身太重", "uncomfortable mass", "burdensome container"]],
  ["size", "The bottle does not fit in a car cup holder.", ["cup holder fit", "bottle too wide", "oversized base", "杯架放不下", "vehicle storage mismatch", "diameter problem"]],
  ["clean", "Residue remains in the narrow opening after cleaning.", ["cleaning residue", "narrow opening", "hard to wash", "难以清洗", "dirt inaccessible", "brush cannot reach"]],
  ["color", "The outer paint peeled away after gentle washing.", ["paint peeled", "color coating damage", "flaking finish", "外漆脱落", "surface appearance deteriorates", "washing removes coating"]],
  ["delivery", "The bottle arrived dented in a damaged package.", ["arrived dented", "damaged package", "shipping damage", "运输破损", "delivery crushed product", "packaging protection failure"]],
  ["noise", "The loose lid makes a rattling noise while walking.", ["rattling noise", "loose lid sound", "noisy bottle", "瓶盖异响", "walking causes clatter", "lid vibration sound"]],
  ["straw", "The straw clogs and liquid cannot pass through.", ["straw clogs", "blocked drinking tube", "cannot sip", "吸管堵塞", "liquid flow blocked", "drinking passage obstruction"]],
] as const;

export function reviewRetrievalFixture() {
  const documents: ReviewDocumentInput[] = [];
  const cases: Array<{ id: string; query: string; relevantExternalIds: string[]; vector: number[] }> = [];
  topics.forEach(([topic, content, queries], index) => {
    const vector = topics.map((_, dimension) => dimension === index ? 1 : 0);
    const relevantExternalIds = Array.from({ length: 3 }, (_, version) => `synthetic-${topic}-${version}`);
    relevantExternalIds.forEach((externalId, version) => documents.push({ marketplace: "amazon.com", asin: "B0SYNTH001",
      documentType: version === 2 ? "qa" : "review", externalId, rating: version === 2 ? null : 2,
      reviewedAt: "2026-11-01", title: `Synthetic ${topic} ${version}`, content: `${content} Synthetic authored example ${version}.`,
      sourceType: "synthetic", sourceReference: "synthetic-review-retrieval-v1", authorizationReference: null,
      embedding: { model: "synthetic-topic-vector-v1", vector } }));
    queries.forEach((query, queryIndex) => cases.push({ id: `${topic}-${queryIndex}`, query, relevantExternalIds, vector }));
  });
  return { documents, cases };
}
