import assert from "node:assert/strict";
import { test } from "node:test";
import { Clock } from "../src/game/clock.ts";
import { Engine } from "../src/game/engine.ts";
import type { EngineTransport } from "../src/game/engine.ts";
import { fens } from "../src/utils/consts.ts";
import { ScoreType } from "../src/utils/chess.ts";
import { deferred } from "./fixtures.ts";

class Worker implements EngineTransport {
  readonly commands: string[] = [];
  private readonly listeners = new Set<(line: string) => void>();
  private readonly reply: (command: string) => string | undefined;
  terminated = false;

  constructor(reply: (command: string) => string | undefined) {
    this.reply = reply;
  }

  postMessage(command: string) {
    this.commands.push(command);
    const response = this.reply(command);
    if (response !== undefined) {
      this.emit(response);
    }
  }

  emit(line: string) {
    for (const listener of this.listeners) {
      listener(line);
    }
  }

  addMessageListener(listener: (line: string) => void) {
    this.listeners.add(listener);
  }

  removeMessageListener(listener: (line: string) => void) {
    this.listeners.delete(listener);
  }

  terminate() {
    this.terminated = true;
  }
}

function clocks(used = false) {
  return { used, white: new Clock(), black: new Clock() };
}

test("sends engine options, normalizes rank ten and parses synchronous position responses", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const worker = new Worker((command) => ({
    isready: "readyok",
    fen: `fen: ${fens.start}`,
    checkers: "checkers: a10 f6",
    valid_moves: "valid_moves: b9a10q b9a10n",
  })[command]);
  const engine = new Engine(clocks(), async () => worker, 3);
  t.after(() => engine.quit());
  await engine.newGame({ depth: 4 });
  assert.deepEqual(worker.commands, ["setoption name Threads value 3", "ucinewgame", "isready"]);
  const position = `${fens.start} moves b9a:q`;
  assert.equal((await engine.fen(position)).color, "white");
  assert.deepEqual(await engine.checkers(position), ["a:", "f6"]);
  assert.deepEqual(await engine.validMoves(position), {
    destinations: { b9: ["a:"] },
    promotions: { "b9a:": ["q", "n"] },
  });
  assert.deepEqual(worker.commands.slice(3), ["fen", "checkers", "valid_moves"].flatMap((command) =>
    [`position fen ${fens.start} moves b9a10q`, command]
  ));
  engine.stopThinking();
  const loggedCommands = log.mock.calls
    .filter(({ arguments: args }) => args[0] === "request:")
    .map(({ arguments: args }) => args[1]);
  assert.deepEqual(loggedCommands, worker.commands);
});

test("search sends milliseconds and live times; diagnostics cannot become the best move", async (t) => {
  t.mock.method(console, "log", () => {});
  const time = clocks(true);
  time.white.set(8749.75);
  time.black.set(6300);
  const worker = new Worker((command) => command === "isready" ? "readyok" : undefined);
  const engine = new Engine(time, async () => worker);
  t.after(() => engine.quit());
  await engine.newGame({ depth: 6, moveTime: 1.5, increment: 0.25 });
  const scores: unknown[] = [];
  const unsubscribe = engine.subscribeScore((score) => scores.push(score));
  const search = engine.calculateMove(fens.start);
  assert.equal(worker.commands.at(-1), "go depth 6 movetime 1500 wtime 8750 btime 6300 winc 250 binc 250");
  worker.emit("info depth 3 score mate -2\r\ninfo string diagnostic score cp 500 bestmove j6j5\n<ERROR>Qb6g1");
  engine.stopThinking();
  assert.equal(worker.commands.at(-1), "stop");
  worker.emit("bestmove Qd8d4 ponder e3g3");
  assert.deepEqual(await search, { from: "d8", to: "d4", coronation: "Q", promotion: "" });
  assert.deepEqual(scores, [{ type: ScoreType.Mate, value: -2 }]);
  unsubscribe();
  worker.emit("info depth 4 score cp 100");
  assert.equal(scores.length, 1);
});

test("a no-move reply resolves the pending search without retrying", async (t) => {
  t.mock.method(console, "log", () => {});
  const worker = new Worker((command) => ({
    isready: "readyok",
    "go depth 1": "bestmove (none)",
  })[command]);
  const engine = new Engine(clocks(), async () => worker);
  t.after(() => engine.quit());
  await engine.newGame({ depth: 1 });
  assert.equal(await engine.calculateMove(fens.start), undefined);
  assert.equal(worker.commands.filter((command) => command === "go depth 1").length, 1);
});

test("untimed searches with no depth or move time limit can be stopped for the best move", async (t) => {
  t.mock.method(console, "log", () => {});
  const worker = new Worker((command) => ({
    isready: "readyok",
    stop: "bestmove g2g3",
  })[command]);
  const engine = new Engine(clocks(), async () => worker);
  t.after(() => engine.quit());
  await engine.newGame({});
  const search = engine.calculateMove(fens.start);
  assert.equal(worker.commands.at(-1), "go infinite");
  engine.stopThinking();
  assert.equal(worker.commands.at(-1), "stop");
  assert.equal((await search)?.to, "g3");
});

test("a timed-out query replaces the worker and retries the position on the new worker", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const frozen = new Worker((command) => command === "isready" ? "readyok" : undefined);
  const ready = new Worker((command) => ({ isready: "readyok", fen: `fen: ${fens.start}` })[command]);
  const workers = [frozen, ready];
  const engine = new Engine(clocks(), async () => {
    const worker = workers.shift();
    assert(worker);
    return worker;
  });
  t.after(() => engine.quit());
  await engine.newGame({});
  const request = engine.fen(fens.start);
  t.mock.timers.tick(5000);
  assert.equal((await request).to, fens.start);
  assert.equal(frozen.terminated, true);
  assert.deepEqual(ready.commands, ["ucinewgame", "isready", `position fen ${fens.start}`, "fen"]);
});

test("quit settles pending reads and searches and discards the late worker from startup", async (t) => {
  t.mock.method(console, "log", () => {});
  const worker = new Worker((command) => command === "isready" ? "readyok" : undefined);
  const pending = deferred<Worker>();
  let creations = 0;
  const engine = new Engine(clocks(), () => ++creations <= 2 ? Promise.resolve(worker) : pending.promise);
  await engine.newGame({});
  const query = engine.validMoves(fens.start);
  engine.quit();
  await assert.rejects(query, { name: "AbortError" });
  assert.equal(worker.terminated, true);
  await engine.newGame({});
  const search = engine.calculateMove(fens.start);
  engine.quit();
  await assert.rejects(search, { name: "AbortError" });
  const starting = engine.newGame({});
  engine.quit();
  const late = new Worker(() => undefined);
  pending.resolve(late);
  await assert.rejects(starting, { name: "AbortError" });
  assert.equal(late.terminated, true);
  assert.deepEqual(late.commands, []);
});
