import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const executable = process.env.ROYAL100_ENGINE
  ? resolve(process.env.ROYAL100_ENGINE)
  : fileURLToPath(new URL("../../royal100", import.meta.url));
export const wasmScript = process.env.ROYAL100_WASM && resolve(process.env.ROYAL100_WASM);
const wasmDriver = fileURLToPath(new URL("./wasm-node.mjs", import.meta.url));
export const timeout = Number(process.env.ROYAL100_TIMEOUT_MS ?? 15000);
assert.ok(Number.isSafeInteger(timeout) && timeout > 0, "ROYAL100_TIMEOUT_MS must be a positive integer");
assert.ok(!(wasmScript && process.env.ROYAL100_ENGINE), "choose either ROYAL100_WASM or ROYAL100_ENGINE");

export const startFen = "rnbskqtbnr/pppppppppp/55/55/55/55/55/55/PPPPPPPPPP/RNBSKQTBNR w KQkq Ss - 0 1";
export const cycle = ["b1c3", "b10c8", "c3b1", "c8b10"];
const squareToken = "[a-j](?:10|[1-9])";
export const moveToken = `${squareToken}${squareToken}[qnbr]?`;
const squarePattern = new RegExp(`^${squareToken}$`);
const movePattern = new RegExp(`^${moveToken}$`);
export const win = side => ({ state: "Win", side, reason: "Mate" });
export const draw = reason => ({ state: "Draw", reason });

export function launch(t, ...args) {
  assert.ok(!wasmScript || args.length === 0, "WASM exposes the UCI command interface");
  const [program, ...argv] = wasmScript ? [process.execPath, wasmDriver, wasmScript] : [executable, ...args];
  const child = spawn(program, argv, { stdio: ["pipe", "pipe", "pipe"] });
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const lines = output[Symbol.asyncIterator]();
  const recent = [];
  let stderr = "";
  let processError;
  const closed = new Promise(resolve => child.once("close", (code, signal) => resolve({ code, signal })));
  child.on("error", error => { processError = error; });
  child.stdin.on("error", error => { processError ??= error; });
  child.stderr.setEncoding("utf8").on("data", text => { stderr = (stderr + text).slice(-4000); });

  t.after(async () => {
    child.kill("SIGKILL");
    await closed;
    output.close();
  });

  function log(direction, line) {
    recent.push(`${direction} ${line.slice(0, 500)}`);
    if (recent.length > 24) recent.shift();
  }

  function fail(message) {
    return new Error([
      `${[wasmScript ?? executable, ...args].join(" ")}: ${message}`,
      processError?.message, ...recent, stderr && `stderr:\n${stderr}`,
    ].filter(Boolean).join("\n"));
  }

  function send(command) {
    log(">", command);
    child.stdin.write(`${command}\n`);
  }

  async function bounded(task, description) {
    let timer;
    try {
      return await Promise.race([
        task,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            child.kill("SIGKILL");
            reject(fail(`timed out after ${timeout} ms waiting for ${description}`));
          }, timeout);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function readUntil(done, description) {
    return bounded((async () => {
      const reply = [];
      while (true) {
        const { value: line, done: ended } = await lines.next();
        if (ended) break;
        log("<", line);
        reply.push(line);
        if (done(line)) return reply;
      }
      const { code, signal } = await closed;
      throw fail(`exited (${signal ?? code}) while waiting for ${description}`);
    })(), description);
  }

  async function command(text, end) {
    send(text);
    return readUntil(line => end.test(line) || line.startsWith("error "), end);
  }

  return {
    send,
    command,
    async line() {
      return (await readUntil(() => true, "one reply line"))[0];
    },
    async exit(command) {
      if (command) send(command);
      else child.stdin.end();
      const { code, signal } = await bounded(closed, "clean exit");
      if (code !== 0) throw fail(`exited with ${signal ?? code}`);
    },
  };
}

export function rulesClient(engine, uci = false) {
  let sequence = 0;
  return async function rules(request) {
    const id = String(++sequence);
    const body = { id, ...request };
    const line = JSON.stringify(body);
    let data;
    if (uci) {
      const reply = (await engine.command(`rules ${line}`, /^rules: /)).at(-1);
      assert.ok(reply.startsWith("rules: "), reply);
      data = JSON.parse(reply.slice(7));
    } else {
      engine.send(line);
      data = JSON.parse(await engine.line());
    }
    assert.equal(data.id, body.id, `request ID for ${line}`);
    return data;
  };
}

export async function worker(t) {
  if (wasmScript) {
    const engine = launch(t);
    return { engine, rules: rulesClient(engine, true) };
  }
  const engine = launch(t, "--rules");
  const hello = JSON.parse(await engine.line());
  assert.equal(hello.protocol, 1);
  assert.equal(hello.ready, true);
  assert.match(hello.buildId, /\S/);
  if (process.env.ROYAL100_BUILD_ID !== undefined) {
    assert.equal(hello.buildId, process.env.ROYAL100_BUILD_ID);
  }
  return { engine, rules: rulesClient(engine) };
}

export async function state(rules, op, position, action) {
  const reply = await rules({ op, position, action });
  assert.ok(reply.state && !reply.code, JSON.stringify({ op, position, action, reply }));
  const s = reply.state;
  const fields = s.fen.split(" ");
  assert.equal(fields.length, 7, s.fen);
  assert.equal(s.turn, { w: "white", b: "black" }[fields[1]], s.fen);
  assert.ok(Number.isSafeInteger(s.halfMoves) && s.halfMoves >= 0, s.fen);
  assert.equal(String(s.halfMoves), fields[5], s.fen);
  assert.ok(Array.isArray(s.checkers), s.fen);
  assert.equal(s.checkers.length, new Set(s.checkers).size, s.fen);
  for (const square of s.checkers) assert.match(square, squarePattern);
  assert.ok(Array.isArray(s.legal), s.fen);
  assert.equal(s.legal.length, new Set(s.legal).size, s.fen);
  assert.equal(s.result === null, s.legal.length > 0, s.fen);
  if (s.pending === null) {
    for (const move of s.legal) assert.match(move, movePattern);
  } else {
    assert.equal(typeof s.pending.before, "string");
    assert.match(s.pending.capture, movePattern);
    assert.deepEqual(s.legal, ["accept", "decline"]);
  }
  if (op === "apply") assert.equal(s.record?.action, action);
  return s;
}

export function sameState(actual, expected) {
  const unordered = s => ({ ...s, checkers: [...s.checkers].sort(), legal: [...s.legal].sort() });
  assert.deepEqual(unordered(actual), unordered(expected));
}

export function legal(state, expected, from = "") {
  assert.deepEqual(state.legal.filter(move => move.startsWith(from)).sort(), [...expected].sort(), state.fen);
}

export async function transition(rules, position, action, fen, record) {
  const applied = await state(rules, "apply", position, action);
  assert.equal(applied.fen, fen, action);
  assert.deepEqual(applied.record, { action, ...record });
  return applied;
}

export async function errorCode(rules, request, code, index) {
  const { id, ...reply } = await rules(request);
  assert.deepEqual(reply, index === undefined ? { code } : { code, index }, JSON.stringify(request));
}
