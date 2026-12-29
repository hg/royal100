// Linear memory can only grow. Reading after each operation includes scratch
// allocations that have already been released by Rust.
import assert from "node:assert/strict";
import {connect} from "./engine.mjs";
import {endings} from "./positions.mjs";

const engine = await connect(process.argv[2] || "engine/royal100.js");
const threaded = process.env.ROYAL100_WASM_MODE === "threaded";
const cap = threaded ? 16 : 1;
async function report(label) {
  const [line] = await engine.command("memory", /^memory:/);
  const bytes = Number(line.split(" ")[1]);
  console.log(label, bytes / 2 ** 20, "MiB");
  assert.ok(bytes < 2 ** 31);
}
async function resize(n) {
  const count = Math.min(n,cap);
  assert.deepEqual(await engine.command(`setoption name Threads value ${n}\nthreads`, /^threads:/),
    [`threads: ${count}`]);
  await report(`pool ${count}`);
}
try {
  const cycles=Number(process.env.STRESS_CYCLES || 0);
  assert.ok(Number.isSafeInteger(cycles) && cycles>=0);
  for(let cycle=0;cycle<=cycles;cycle++) {
    for (const n of cycle ? [1,cap] : [1,4,1,3,128,1,cap+1]) {
      await resize(n);
      for (let i=0;i<(cycle?20:10);i++) {
        const lines = await engine.command("go infinite\nisready\nstop\nisready", /^bestmove /);
        assert.ok(lines.includes("readyok"));
        assert.deepEqual(await engine.command("", /^readyok/), ["readyok"]);
      }
    }
  }
  const deep = await engine.command("go depth 10", /^bestmove /,120000);
  assert.ok(deep.some(line=>line.startsWith("info depth 10 ")));
  await report("depth 10");
  for (const [fen,score] of [
    ...endings,
    ...["P","S","BB","NN","Rn"].map(pieces=>[
      `9k/55/55/55/55/55/55/55/2${pieces}${8-pieces.length}/K9 w - - - 0 1`
    ]),
  ]) {
    await engine.install(fen,[]);
    const reply = await engine.command("go depth 1", /^bestmove /,120000);
    if (score) assert.ok(reply.some(line=>line.includes(`score ${score} `)), reply.join("\n"));
    await report(fen);
  }
  await resize(1);
  await resize(128);
} finally {
  await engine.close();
}
