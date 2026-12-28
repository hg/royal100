import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { read } from "chessgroundx/fen.js";
import { key2pos } from "chessgroundx/util.js";
import * as rules from "../src/game/rules.ts";
import { defaultConfig, OpponentType } from "../src/game/types.ts";
import { parseBestChoice, parseBestMove, parseFen } from "../src/utils/chess.ts";
import { boardDimensions, depth, pieces } from "../src/utils/consts.ts";
import { generate960 } from "../src/utils/variants.ts";

const defaultEngine = fileURLToPath(new URL("../../engine/royal100", import.meta.url));

function nativeEngine(path, searchDepth, signal) {
  const child = spawn(path, { stdio: ["pipe", "pipe", "inherit"], signal });
  const closed = new Promise(resolve => child.once("close", resolve));
  let failure;
  child.on("error", error => { failure = error; });
  child.stdin.on("error", error => { failure ??= error; });
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let sequence = 0;

  async function command(text, expected, onLine) {
    signal.throwIfAborted();
    child.stdin.write(`${text}\n`);
    for (;;) {
      const { value: line, done } = await replies.next();
      signal.throwIfAborted();
      if (done) throw new Error(`Engine exited while waiting for ${expected}`, { cause: failure });
      if (/^(error |Unknown command:|No such option:)/.test(line)) throw new Error(line);
      if (expected.test(line)) return line;
      onLine?.(line);
    }
  }

  async function request(body) {
    const id = String(++sequence);
    const line = await command(`rules ${JSON.stringify({ ...body, id })}`, /^rules: /);
    const reply = JSON.parse(line.slice(7));
    if (reply.id !== id) throw new Error("Unexpected rules reply ID");
    if (reply.code) throw new Error(`Engine rejected ${body.op}: ${reply.code}`);
    return reply;
  }

  return {
    async configureThreads(requested) {
      let limits;
      await command("uci", /^uciok$/, line => {
        const option = /^option name Threads type spin default \d+ min (\d+) max (\d+)$/i.exec(line);
        if (option) limits = [Number(option[1]), Number(option[2])];
      });
      const [min, max] = limits ?? [1, 1];
      const threads = integer(requested ?? String(min), "threads", min, max);
      if (limits) await command(`setoption name Threads value ${threads}\nisready`, /^readyok$/);
      return threads;
    },
    newGame() {
      return command("ucinewgame\nisready", /^readyok$/);
    },
    async replay(input, verify) {
      const { states, id } = await request({ ...input, op: "replay" });
      if (!Array.isArray(states) || states.length !== input.actions.length + 1 || !verify(states)) {
        throw new Error("Engine replay did not match the game history");
      }
      const reply = await request({ op: "install", verified: id });
      if (!reply.installed) throw new Error("Engine did not install the replayed position");
      return states;
    },
    async search(choice) {
      let tableDraw = false;
      const line = await command(`go depth ${searchDepth}`, /^best(move|choice) /, info => {
        if (info === "info string tablebase draw") tableDraw = true;
      });
      const best = choice ? parseBestChoice(line) : parseBestMove(line);
      return { best, tableDraw };
    },
    close() {
      child.stdin.end();
      return closed;
    },
  };
}

async function play(engine, fen) {
  await engine.newGame();
  let branch = await rules.initial(engine, fen);
  const start = rules.current(branch).fen;
  const moves = [];
  let tableDrawPlies = 0;
  let state = rules.current(branch);
  while (!state.result) {
    const choice = Boolean(state.pending);
    const { best, tableDraw } = await engine.search(choice);
    const action = choice ? best?.choice : best && rules.token(best);
    if (!state.legal.includes(action)) {
      throw new Error(`Engine returned ${action ?? "no action"} at ${state.fen}`);
    }
    branch = await rules.advance(engine, branch, action, moves.length);
    state = rules.current(branch);
    if (choice) moves[moves.length - 1] = rules.answered(moves.at(-1), state);
    else moves.push(rules.record(state));
    tableDrawPlies = tableDraw && !choice ? tableDrawPlies + 1 : 0;
  }
  return { start, moves, tableDrawPlies, result: rules.outcome(state), checkpoint: branch.checkpoint };
}

// Scattered traversals across a long reversible stretch are normal piece
// movement; a shuffle has to repeat back and forth in a short interval.
const shuffleWindow = 12;

function isShuffle(forward, back) {
  const plies = [
    ...forward.map(ply => ({ ply, forward: true })),
    ...back.map(ply => ({ ply, forward: false })),
  ].sort((a, b) => a.ply - b.ply);
  let first = 0;
  let forwards = 0;
  let backwards = 0;

  for (let last = 0; last < plies.length; last++) {
    if (plies[last].forward) forwards++;
    else backwards++;
    while (plies[last].ply - plies[first].ply > shuffleWindow) {
      if (plies[first].forward) forwards--;
      else backwards--;
      first++;
    }
    if (forwards >= 2 && backwards >= 2) return true;
  }
  return false;
}

function hasMatingMaterial(boardFen) {
  const nonKings = boardFen.replace(/[\d/Kk]/g, "");
  if (/^[bn]?$/i.test(nonKings)) return false;
  if (!/^b+$/i.test(nonKings)) return true;

  // Bishops confined to one square colour cannot cover the other escapes.
  const bishopSquareColors = new Set();
  for (const [square, piece] of read(boardFen, boardDimensions).pieces) {
    if (piece.role !== pieces.bishop) continue;
    const [file, rank] = key2pos(square);
    bishopSquareColors.add((file + rank) % 2);
  }
  return bishopSquareColors.size > 1;
}

export function findLoops(start, moves, tableDrawPlies = 0) {
  const { pieces: boardFen, halfMoves } = parseFen(moves.at(-1)?.fen ?? start);

  // Restrict detection to the reversible stretch leading to the result.
  // A draw proven only after some of those moves may still be a missed win.
  const first = Math.max(0, moves.length - halfMoves);
  if (tableDrawPlies >= moves.length - first || !hasMatingMaterial(boardFen))
    return { positions: [], shuffles: [] };

  const positions = new Map();
  const shuffles = new Map();

  for (let i = first; i <= moves.length; i++) {
    const fen = moves[i - 1]?.fen ?? start;
    const key = fen.split(" ", 5).join(" "); // Keep rights and en passant, drop both counters.
    if (!positions.has(key)) positions.set(key, []);
    positions.get(key).push(i);

    const move = moves[i];
    if (!move || move.from === move.to) continue;
    const squares = [move.from, move.to].sort();
    const shuffleKey = [move.color, move.piece.role, ...squares].join(" ");
    if (!shuffles.has(shuffleKey)) {
      shuffles.set(shuffleKey, { color: move.color, piece: move.piece.role, squares, forward: [], back: [] });
    }
    const pair = shuffles.get(shuffleKey);
    const plies = move.from === squares[0] ? pair.forward : pair.back;
    plies.push(i + 1);
  }

  return {
    positions: Array.from(positions, ([fen, plies]) => ({ fen, plies }))
      .filter(position => position.plies.length >= 3),
    shuffles: Array.from(shuffles.values()).filter(pair => isShuffle(pair.forward, pair.back)),
  };
}

async function saveLoop(game, searchDepth, selfPlay, outDir) {
  const path = resolve(outDir, `${Date.now()}.royal100`);
  const config = {
    ...defaultConfig, opponent: OpponentType.Auto, depth: searchDepth, plyTime: undefined,
    fen: game.start, totalTime: 0, plyIncrement: 0,
  };
  const save = {
    version: 2, runningSide: null, replayCheckpoint: game.checkpoint,
    state: game.result, moves: game.moves, undo: config.undo, config,
    clocks: {
      white: { remaining: 0, total: 0 },
      black: { remaining: 0, total: 0 },
    },
    selfPlay,
  };
  await mkdir(outDir, { recursive: true });
  await writeFile(path, JSON.stringify(save, null, 2) + "\n", { flag: "wx" });
  return path;
}

function integer(value, name, min, max) {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`--${name} must be an integer from ${min} to ${max}`);
  }
  return number;
}

async function main() {
  const { values } = parseArgs({
    options: {
      fen: { type: "string" },
      depth: { type: "string", default: String(depth.default) },
      threads: { type: "string" },
      jobs: { type: "string" },
      iterations: { type: "string", default: "1" },
      engine: { type: "string", default: defaultEngine },
      "out-dir": { type: "string", default: "self-play-results" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(`Usage: node chess-ui/scripts/self-play.mjs [options]
  --fen FEN          Use this starting position for every game
                     (default: a random Royal 960 position for every game)
  --depth N          Fixed search depth for both sides (${depth.min}–${depth.max}, default: ${depth.default})
  --threads N        Search threads per engine (default: 1)
  --jobs N           Concurrent games (default: available CPUs divided by threads per engine)
  --iterations N     Games to play (default: 1; 0 runs until stopped)
  --engine PATH      Native engine binary (default: engine/royal100)
  --out-dir DIR      Directory for flagged saves (default: self-play-results)`);
    return;
  }
  const searchDepth = integer(values.depth, "depth", depth.min, depth.max);
  const iterations = integer(values.iterations, "iterations", 0, Number.MAX_SAFE_INTEGER);
  const cpus = availableParallelism();
  const requestedJobs = values.jobs === undefined ? undefined : integer(values.jobs, "jobs", 1, cpus);
  const enginePath = resolve(values.engine);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const engines = [];
  const workers = [];
  let nextGame = 1;
  let completed = 0;
  let saved = 0;

  function startEngine() {
    const engine = nativeEngine(enginePath, searchDepth, controller.signal);
    engines.push(engine);
    return engine;
  }

  async function playGames(engine, threads) {
    while (!controller.signal.aborted && (!iterations || nextGame <= iterations)) {
      const i = nextGame++;
      const fen = values.fen ?? generate960();
      console.log(`Game ${i}: ${fen}`);
      const game = await play(engine, fen);
      completed++;
      if (game.result.reason === "HalfMoves") {
        const loops = findLoops(game.start, game.moves, game.tableDrawPlies);
        if (loops.positions.length || loops.shuffles.length) {
          const path = await saveLoop(game, searchDepth, { engine: enginePath, threads, iteration: i, loops },
                                      values["out-dir"]);
          console.log(`Saved ${path} (game ${i}: ${loops.positions.length} repeated positions, ${loops.shuffles.length} move pairs)`);
          saved++;
          continue;
        }
      }
      console.log(`Skipped game ${i}: ${game.result.reason} after ${game.moves.length} plies`);
    }
  }

  try {
    const first = startEngine();
    const threads = await first.configureThreads(values.threads);
    const jobs = Math.min(iterations || Infinity, requestedJobs ?? Math.max(1, Math.floor(cpus / threads)));
    console.log(`Concurrent games: ${jobs}; search threads per engine: ${threads}`);
    workers.push(playGames(first, threads));
    for (let i = 1; i < jobs; i++) {
      const engine = startEngine();
      workers.push(engine.configureThreads(values.threads).then(count => playGames(engine, count)));
    }
    await Promise.all(workers);
  } catch (error) {
    if (!controller.signal.aborted) {
      stop();
      throw error;
    }
  } finally {
    await Promise.allSettled(workers);
    await Promise.all(engines.map(engine => engine.close()));
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
  if (controller.signal.aborted) console.log("Stopped; incomplete games discarded.");
  console.log(`${completed} completed, ${saved} saved.`);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(`Self-play: ${error.message}${error.cause ? ` (${error.cause.message})` : ""}`);
    process.exitCode = 1;
  }
}
