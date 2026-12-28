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

test("dispatch uses the remainder of one search budget, never movetime 0", async t => {
  let now = 0;
  const worker = new Worker(command => {
    if (command==="isready") return "readyok";
    if (command==="go movetime 1000") { now+=600; return "bestchoice accept reply a9j9"; }
    if (command==="go movetime 350") return "bestmove a9j9";
  });
  const engine = new Engine(clocks(),async()=>worker,undefined,()=>now);
  t.after(()=>engine.quit());
  await engine.newGame({moveTime:1});
  const choice=await engine.search(true,1000);
  assert.ok(choice && "choice" in choice && choice.choice==="accept");
  now+=50;
  const move=await engine.search(false,1000);
  assert.ok(move && "to" in move && move.to==="j9");
  for (now of [999.5,1000,1200]) assert.equal(await engine.search(false,1000),undefined);
  assert.equal(worker.commands.filter(c=>c.startsWith("go")).length,2);
});

test("validation expires across worker generations, even before a delayed watchdog task",async t=>{
  let now = 0;
  const workers: Worker[]=[];
  const engine = new Engine(clocks(),async()=>{
    const worker = new Worker(command=>{
      if (command==="isready") return "readyok";
      if (!command.startsWith("rules ")) return;
      now+=5000;
      return "rules: "+JSON.stringify({id:JSON.parse(command.slice(6)).id,code:"illegal_action"});
    });
    workers.push(worker);
    return worker;
  },undefined,()=>now);
  t.after(()=>engine.quit());
  await engine.newGame({});
  await assert.rejects(engine.replay({position:{fen:fens.start},actions:[]},()=>true),/unavailable/);
  assert.equal(workers.length,2);
  assert.ok(workers.every(w=>w.terminated));
});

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
  assert.deepEqual(worker.commands, ["setoption name Threads value 1", "ucinewgame", "isready"]);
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

test("uses one thread for fixed depth and all threads for uncapped timed or unbounded games", async (t) => {
  t.mock.method(console, "log", () => {});
  const cases: [boolean, Parameters<Engine["newGame"]>[0], string][] = [
    [false, { depth: 4 }, "setoption name Threads value 1"],
    [true, { depth: 4 }, "setoption name Threads value 1"],
    [true, { depth: 4, moveTime: 1 }, "setoption name Threads value 1"],
    [true, { moveTime: 1 }, "setoption name Threads value 4"],
    [true, {}, "setoption name Threads value 4"],
    [false, { moveTime: 1 }, "setoption name Threads value 4"],
    [false, {}, "setoption name Threads value 4"],
  ];
  for (const [used, options, expected] of cases) {
    const workers: Worker[] = [];
    const engine = new Engine(clocks(used), async () => {
      const worker = new Worker(command => command === "isready" ? "readyok" : undefined);
      workers.push(worker);
      return worker;
    }, 4);
    await engine.newGame(options);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].commands[0], expected, JSON.stringify({ used, options }));
    engine.quit();
  }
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

test("stop can be retried if the worker throws while posting it", async (t) => {
  t.mock.method(console, "log", () => {});
  let attempts = 0;
  const worker = new Worker((command) => {
    if (command === "isready") return "readyok";
    if (command === "stop") {
      if (++attempts === 1) throw new Error("stop delivery failed");
      return "bestmove g2g3";
    }
  });
  const engine = new Engine(clocks(), async () => worker);
  await engine.newGame({});
  const search = engine.calculateMove(fens.start);
  t.after(async () => {
    engine.quit();
    await Promise.allSettled([search]);
  });

  assert.throws(() => engine.stopThinking(), /stop delivery failed/);
  engine.stopThinking();
  assert.equal(attempts, 2);
  assert.equal((await search)?.to, "g3");
});

test("a stop requested while a search is queued is sent after go", async (t) => {
  t.mock.method(console, "log", () => {});
  const started = deferred<void>();
  const worker = new Worker((command) => {
    if (command === "isready") return "readyok";
    if (command === "go infinite") started.resolve();
    if (command === "stop" && worker.commands.at(-2) === "go infinite") return "bestmove g2g3";
  });
  const engine = new Engine(clocks(), async () => worker);
  await engine.newGame({});
  const read = engine.fen(fens.start);
  const search = engine.calculateMove(fens.start);
  t.after(async () => {
    engine.quit();
    await Promise.allSettled([read, search]);
  });

  engine.stopThinking();
  assert.equal(worker.commands.at(-1), "fen");
  worker.emit(`fen: ${fens.start}`);
  assert.equal((await read).to, fens.start);
  await started.promise;
  assert.deepEqual(worker.commands.slice(-2), ["go infinite", "stop"]);
  assert.equal((await search)?.to, "g3");
});

test("overlapping queries get separate replies from their own positions", async (t) => {
  t.mock.method(console, "log", () => {});
  const blackFen = fens.start.replace(" w ", " b ");
  const worker = new Worker((command) => {
    if (command === "isready") return "readyok";
    if (command === "fen" && worker.commands.at(-2) === `position fen ${blackFen}`) {
      return `fen: ${blackFen}`;
    }
  });
  const engine = new Engine(clocks(), async () => worker);
  t.after(() => engine.quit());
  await engine.newGame({});
  const first = engine.fen(fens.start);
  const second = engine.fen(blackFen);
  assert.deepEqual(worker.commands.slice(2), [`position fen ${fens.start}`, "fen"]);

  worker.emit(`fen: \nfen: ${fens.start}`);
  const results = await Promise.all([first, second]);
  assert.deepEqual(results.map(({ color }) => color), ["white", "black"]);
  assert.deepEqual(worker.commands.slice(2), [
    `position fen ${fens.start}`, "fen", `position fen ${blackFen}`, "fen",
  ]);
});

test("a timed-out query retries on the replacement worker before the next query", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const frozen = new Worker((command) => command === "isready" ? "readyok" : undefined);
  const ready = new Worker((command) => ({
    isready: "readyok",
    fen: `fen: ${fens.start}`,
    checkers: "checkers: a10",
  })[command]);
  const workers = [frozen, ready];
  const engine = new Engine(clocks(), async () => {
    const worker = workers.shift();
    assert(worker);
    return worker;
  });
  t.after(() => engine.quit());
  await engine.newGame({});
  const request = engine.fen(fens.start);
  const queued = engine.checkers(fens.start);
  t.mock.timers.tick(5000);
  assert.equal((await request).to, fens.start);
  assert.deepEqual(await queued, ["a:"]);
  assert.equal(frozen.terminated, true);
  assert.deepEqual(ready.commands, [
    "ucinewgame", "isready", `position fen ${fens.start}`, "fen",
    `position fen ${fens.start}`, "checkers",
  ]);
});

test("quit settles pending reads and searches and discards the late worker from startup", async (t) => {
  t.mock.method(console, "log", () => {});
  const worker = new Worker((command) => command === "isready" ? "readyok" : undefined);
  const pending = deferred<Worker>();
  let creations = 0;
  const engine = new Engine(clocks(), () => ++creations <= 2 ? Promise.resolve(worker) : pending.promise);
  await engine.newGame({});
  const query = engine.validMoves(fens.start);
  const queued = engine.fen(fens.start);
  engine.quit();
  await assert.rejects(query, { name: "AbortError" });
  await assert.rejects(queued, { name: "AbortError" });
  assert.equal(worker.commands.includes("fen"), false);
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

test("quit rejects queued requests without waiting for the worker factory", async (t) => {
  t.mock.method(console, "log", () => {});
  const pending = deferred<Worker>();
  const engine = new Engine(clocks(), () => pending.promise);
  const starting = engine.newGame({});
  const queued = engine.validMoves(fens.start);
  engine.quit();

  const rejection = assert.rejects(queued, { name: "AbortError" });
  const rejectedBeforeWorkerArrived = await Promise.race([
    rejection.then(() => true),
    new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
  ]);

  const late = new Worker(() => undefined);
  pending.resolve(late);
  await assert.rejects(starting, { name: "AbortError" });
  await rejection;
  assert.equal(rejectedBeforeWorkerArrived, true);
  assert.equal(late.terminated, true);
  assert.deepEqual(late.commands, []);
});

test("quit rejects an active search while its replacement worker is still being created", async (t) => {
  t.mock.method(console, "log", () => {});
  const broken = new Worker((command) => {
    if (command === "isready") return "readyok";
    if (command === "fen") throw new Error("worker failed");
  });
  const creating = deferred<void>();
  const pending = deferred<Worker>();
  const engine = new Engine(clocks(), () => {
    if (!broken.terminated) return Promise.resolve(broken);
    creating.resolve();
    return pending.promise;
  });
  await engine.newGame({});
  await assert.rejects(engine.fen(fens.start), /worker failed/);
  const search = engine.calculateMove(fens.start);
  const rejection = assert.rejects(search, { name: "AbortError" });
  await creating.promise;
  engine.quit();

  const rejectedBeforeWorkerArrived = await Promise.race([
    rejection.then(() => true),
    new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
  ]);

  const late = new Worker(() => undefined);
  pending.resolve(late);
  await rejection;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(rejectedBeforeWorkerArrived, true);
  assert.equal(late.terminated, true);
  assert.deepEqual(late.commands, []);
});
