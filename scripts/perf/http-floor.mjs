// Measures the raw Node http round-trip floor (no Express), so an API p50 can be
// split into "socket + client" versus "framework + handler".
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";

const server = createServer((_request, response) => {
  response.setHeader("content-type", "application/json");
  response.end('{"ok":true}');
});
await new Promise((done) => server.listen(0, "127.0.0.1", () => done()));
const { port } = server.address();
const samples = [];
for (let index = 0; index < 150; index += 1) {
  const started = performance.now();
  const response = await fetch(`http://127.0.0.1:${port}/x`);
  await response.text();
  if (index >= 25) samples.push(performance.now() - started);
}
samples.sort((left, right) => left - right);
const pick = (fraction) => Math.round((samples[Math.floor(samples.length * fraction)] ?? 0) * 100) / 100;
console.log(JSON.stringify({ rawNodeHttpP50Ms: pick(0.5), rawNodeHttpP95Ms: pick(0.95) }, null, 2));
await new Promise((done) => server.close(() => done()));
