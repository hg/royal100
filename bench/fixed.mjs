// Run one reproducible workload under perf. Compare stdout across builds;
// per-root wall times go to stderr so they don't affect the comparison.
import {performance} from "node:perf_hooks";
import {connect} from "./engine.mjs";
import {throughput} from "./positions.mjs";

const engine = await connect(process.argv[2] ?? "engine/royal100", 1);
try {
  for (const [i, [fen, moves]] of throughput.entries()) {
    await engine.install(fen, moves);
    const start = performance.now();
    const lines = await engine.command("go depth 16", /^best(?:move|choice) /, 120000);
    console.error(`root ${i}: ${(performance.now() - start).toFixed(2)} ms`);
    for (const line of lines) {
      if (/^info depth |^info string completed |^best/.test(line)) {
        console.log(line.replace(/ (?:nps|time|ms) \d+/g, ""));
      }
    }
  }
} finally {
  await engine.close();
}
