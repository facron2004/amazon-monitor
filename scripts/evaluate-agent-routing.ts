import { mkdirSync, writeFileSync } from "node:fs";
import { evaluateAgentRouting } from "../apps/agent/src/eval-routing-set.js";
const result = evaluateAgentRouting();
mkdirSync("output", { recursive: true });
writeFileSync("output/agent-routing-evaluation.json", JSON.stringify(result, null, 2));
const { results: _rows, ...summary } = result;
console.log(JSON.stringify(summary, null, 2));
