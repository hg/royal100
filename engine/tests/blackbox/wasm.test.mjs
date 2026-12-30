import assert from "node:assert/strict";
import { EventEmitter, on } from "node:events";
import { test } from "node:test";
import { launch, startFen, timeout, wasmScript } from "./engine.mjs";
import { loadWasm } from "./wasm-node.mjs";

const wasmOnly = { skip: !wasmScript && "set ROYAL100_WASM to run the WASM host tests" };
const inProcessWasm = wasmScript && process.versions.deno
  ? { skip: "the generated pthread loader cannot start inside Deno's test process" }
  : wasmOnly;
const aPawnFen = "rnbskqtbnr/pppppppppp/55/55/55/P9/55/55/1PPPPPPPPP/RNBSKQTBNR b KQkq Ss - 0 1";
const bPawnFen = "rnbskqtbnr/pppppppppp/55/55/55/1P8/55/55/P1PPPPPPPP/RNBSKQTBNR b KQkq Ss - 0 1";

test("WASM: commands stay ordered during startup, pool growth and shrink", wasmOnly, async t => {
  const engine = launch(t);
  const startup = await engine.command([
    "position startpos moves a2a5",
    "fen",
    "setoption name Threads value 4",
    "position startpos moves b2b5",
    "fen",
    "isready",
  ].join("\n"), /^readyok$/);
  assert.deepEqual(startup.filter(Boolean), [`fen: ${aPawnFen}`, `fen: ${bPawnFen}`, "readyok"]);

  const threaded = await engine.command("go depth 2 searchmoves b9b7", /^bestmove /);
  assert.match(threaded.at(-1), /^bestmove b9b7(?: ponder \S+)?$/);
  const resized = await engine.command([
    "setoption name Threads value 1",
    "fen",
    "setoption name Threads value 3",
    "position startpos",
    "fen",
    "go depth 2 searchmoves b1c3",
  ].join("\n"), /^bestmove /);
  assert.deepEqual(resized.filter(line => line.startsWith("fen: ")), [`fen: ${bPawnFen}`, `fen: ${startFen}`]);
  assert.match(resized.at(-1), /^bestmove b1c3(?: ponder \S+)?$/);
  await engine.exit();
});

test("WASM: reported capacity and actual pool size survive resize and stop", inProcessWasm, async t => {
  const engine = await loadWasm(wasmScript);
  t.after(() => engine.terminate());
  const max = 16;
  assert.equal(engine.maxThreads, max);
  const options = await messages(engine, ["uci"], /^uciok$/);
  assert.ok(options.includes(`option name Threads type spin default 1 min 1 max ${max}`));
  for (const requested of [1,4,1,3,max+1,128,1]) {
    const lines = await messages(engine, [`setoption name Threads value ${requested}`, "threads"], /^threads:/);
    assert.deepEqual(lines, [`threads: ${Math.min(max, requested)}`]);
    const reply = await messages(engine, ["go infinite", "isready", "stop"], /^bestmove /);
    assert.ok(reply.includes("readyok"));
    assert.match(reply.at(-1), /^bestmove [a-j]/);
  }
});

// Use the generated JS API directly here instead of the line protocol bridge.
async function messages(engine, commands, end) {
  const events = new EventEmitter();
  const receive = message => events.emit("message", message);
  const replies = on(events, "message", { signal: AbortSignal.timeout(timeout) });
  const lines = [];
  engine.addMessageListener(receive);
  try {
    for (const command of commands) engine.postMessage(command);
    for await (const [message] of replies) {
      for (const line of message.split(/\r?\n/)) {
        lines.push(line);
        if (end.test(line)) return lines;
      }
    }
  } catch (error) {
    throw new Error(`Waiting for ${end} after ${commands.join(", ")}:\n${lines.join("\n")}`, { cause: error });
  } finally {
    engine.removeMessageListener(receive);
  }
}

test("WASM: listener removal, independent modules and replacement during an infinite search", inProcessWasm, async t => {
  const instances = new Set();
  t.after(() => {
    for (const engine of instances) engine.terminate();
  });
  async function create() {
    const engine = await loadWasm(wasmScript);
    instances.add(engine);
    return engine;
  }

  const first = await create();
  const other = await create();
  const received = [];
  const listener = line => received.push(line);
  first.addMessageListener(listener);
  assert.deepEqual(await messages(first, ["position startpos moves a2a5", "fen"], /^fen: /), [`fen: ${aPawnFen}`]);
  first.removeMessageListener(listener);
  assert.deepEqual(await messages(other, ["position startpos moves b2b5", "fen"], /^fen: /), [`fen: ${bPawnFen}`]);

  const started = await messages(first, ["setoption name Threads value 2", "go infinite"],
    /^(?:info depth \d+|bestmove )/);
  assert.match(started.at(-1), /^info depth \d+/);
  assert.deepEqual(received, [`fen: ${aPawnFen}`]);
  first.terminate();
  instances.delete(first);

  const replacement = await create();
  assert.deepEqual(await messages(replacement, ["fen"], /^fen: /), [`fen: ${startFen}`]);
  assert.deepEqual(await messages(other, ["fen"], /^fen: /), [`fen: ${bPawnFen}`]);
  const result = await messages(replacement, ["go depth 1 searchmoves a2a5"], /^bestmove /);
  assert.match(result.at(-1), /^bestmove a2a5(?: ponder \S+)?$/);
});
