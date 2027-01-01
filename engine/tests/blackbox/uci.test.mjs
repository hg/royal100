import assert from "node:assert/strict";
import { test } from "node:test";
import coronations from "../../../chess-ui/test/data/coronation-rules.json" with { type: "json" };
import {
  draw, errorCode, launch, moveToken, rulesClient, sameState, startFen, state, wasmScript, win,
} from "./engine.mjs";
import { castleFen, doubleCheckFen, enPassantFen, successionFen } from "./positions.mjs";

const bestLine = /^best(?:move|choice)\b/;
const bestMove = new RegExp(`^bestmove (${moveToken})(?: ponder (${moveToken}))?$`);
const noMove = /^bestmove (?:\(none\)|none|0000)$/;

async function query(engine, cmd) {
  const prefix = new RegExp(`^${cmd}:`);
  const line = (await engine.command(cmd, prefix)).at(-1);
  assert.match(line, prefix);
  return line.slice(cmd.length + 1).trim();
}

async function ready(engine, commands = []) {
  const lines = await engine.command([...commands, "isready"].join("\n"), /^readyok$/);
  assert.equal(lines.at(-1), "readyok");
  return lines;
}

async function replay(rules, position, actions) {
  const reply = await rules({ op: "replay", position, actions });
  assert.equal(reply.states?.length, actions.length + 1, JSON.stringify({ position, actions, reply }));
  return reply;
}

async function replayPV(engine, rules, position, line) {
  const moves = line.split(" pv ")[1];
  const { states } = await replay(rules, position, moves.split(/\s+/));
  await ready(engine, [`position fen ${position.fen} moves ${moves}`]);
  assert.equal(await query(engine, "fen"), states.at(-1).fen, moves);
}

async function install(rules, position, actions) {
  const { id, states } = await replay(rules, position, actions);
  assert.equal((await rules({ op: "install", verified: id })).installed, true);
  return states.at(-1);
}

function score(lines, pattern) {
  assert.ok(lines.some(line => line.startsWith("info ") && pattern.test(line)), lines.join("\n"));
}

function ordinaryMove(lines, legal) {
  const match = lines.at(-1).match(bestMove);
  assert.ok(match, lines.join("\n"));
  const [, move, ponder] = match;
  assert.ok(legal.includes(move), lines.join("\n"));
  return { move, ponder };
}

test("UCI: handshake, readiness, options, reset and shutdown", async t => {
  const engine = launch(t);
  const hello = await engine.command("uci", /^uciok$/);
  assert.equal(hello.at(-1), "uciok");
  assert.ok(hello.some(line => /^id name \S/.test(line)), hello.join("\n"));
  for (const name of ["Threads", "MultiPV"]) {
    assert.ok(hello.some(line => line.startsWith(`option name ${name} type spin `)), hello.join("\n"));
  }
  await ready(engine, ["setoption name Threads value 2", "setoption name MultiPV value 1", "ucinewgame"]);
  assert.equal(await query(engine, "fen"), startFen);
  await ready(engine, ["setoption name Threads value 1"]);
  await engine.exit(wasmScript ? undefined : "quit");
});

test("UCI position is transactional and accepts rank-ten and legacy castling notation", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  const actions = ["e2e5", "e9e6", "b1c3", "i10h8"];
  const { states } = await replay(rules, { fen: startFen }, actions);
  await ready(engine, [`position startpos moves ${actions.join(" ")}`]);
  assert.equal(await query(engine, "fen"), states.at(-1).fen);
  assert.deepEqual((await query(engine, "valid_moves")).split(/\s+/).sort(), [...states.at(-1).legal].sort());
  for (const [command, error] of [
    [`position fen ${startFen} extra`, "invalid_position"],
    ["position startpos moves a2a5 a9a6 a5a8", "illegal_action"],
  ]) {
    assert.equal((await engine.command(command, /^error /)).at(-1), `error ${error}`);
    assert.equal(await query(engine, "fen"), states.at(-1).fen);
  }

  await ready(engine, [`position fen ${doubleCheckFen}`]);
  assert.deepEqual((await query(engine, "checkers")).split(/\s+/).sort(), ["a10", "c3"]);
  assert.equal(await query(engine, "valid_moves"), "a1b1");
  await ready(engine, [`position fen ${castleFen}`]);
  const aliases = (await query(engine, "valid_moves")).split(/\s+/);
  for (const move of ["e1c1", "e1h1"]) assert.ok(aliases.includes(move), move);
  for (const move of ["e1a1", "e1j1"]) assert.ok(!aliases.includes(move), move);
  await ready(engine, [`position fen ${castleFen} moves e1h1 e10c10`]);
  assert.equal(await query(engine, "fen"), "2kr5r/55/55/55/55/55/55/55/55/R5RK2 w - - - 19 10");
});

test("UCI position can replay a Royal 960 PV without confusing castling and a king step", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  // Both moves land the king on c1. Only d1a1 also brings the rook to d1.
  const position = { fen: "9k/55/55/55/55/55/55/55/55/R2K6 w Q - - 5 9" };
  await ready(engine, [`position fen ${position.fen}`]);
  const { legal } = await state(rules, "inspect", position);
  assert.deepEqual((await query(engine, "valid_moves")).split(/\s+/).sort(), legal.sort());
  const perft = await engine.command("go perft 1", /^Nodes searched:/);
  assert.deepEqual(perft.slice(0, -1).map(line => line.split(":")[0]).sort(), legal);
  for (const move of ["d1c1", "d1a1"]) {
    await ready(engine, [`position fen ${position.fen}`]);
    const lines = await engine.command(`go depth 1 searchmoves ${move}`, bestLine);
    assert.equal(lines.at(-1).split(" ")[1], move);
    await replayPV(engine, rules, position, lines.at(-2));
  }
});

test("UCI rules: staging does not change the root; install consumes only the matching replay", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  const position = { fen: startFen };
  const rejectInstall = verified => errorCode(rules, { op: "install", verified }, "invalid_history");
  await rejectInstall("missing");
  const first = await replay(rules, position, ["a2a5"]);
  const second = await replay(rules, position, ["b1c3", "b10c8"]);
  await rejectInstall(first.id);
  await rejectInstall("wrong");
  const staged = second.states.at(-1);
  await state(rules, "inspect", { fen: castleFen });
  await state(rules, "verify", { fen: castleFen });
  await state(rules, "apply", { fen: castleFen }, "e1j1");
  assert.equal(await query(engine, "fen"), startFen);
  assert.deepEqual(await rules({ id: "install-1", op: "install", verified: second.id }),
    { id: "install-1", installed: true });
  assert.equal(await query(engine, "fen"), staged.fen);
  await rejectInstall(second.id);

  const third = await replay(rules, position, ["j2j5"]);
  await errorCode(rules, { op: "replay", position, actions: ["j2j5", "j9j4"] }, "illegal_action", 1);
  await rejectInstall(third.id);
  assert.equal(await query(engine, "fen"), staged.fen);
  await ready(engine, ["ucinewgame", "position startpos"]);
  assert.equal(await query(engine, "fen"), startFen);
});

test("UCI searchmoves: rank-ten promotions, castling and en passant use rules tokens", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  for (const [position, move, bad] of [
    [{ fen: castleFen }, "e1j1", "e1h1"],
    [{ fen: enPassantFen }, "b4a3", "b5b4"],
    [{ fen: "1r7k/P9/55/55/55/55/55/55/55/K9 w - - - 12 3" }, "a9b10n", "a9b10"],
    [{ fen: successionFen }, "j9j10", "a1a2"],
  ]) {
    const root = await install(rules, position, []);
    assert.equal((await engine.command(`go depth 1 searchmoves ${bad}`, bestLine)).at(-1), "error invalid_filter");
    const result = await engine.command(`go depth 2 searchmoves ${move}`, bestLine);
    const found = ordinaryMove(result, root.legal);
    assert.equal(found.move, move);
    if (found.ponder) await replay(rules, position, [move, found.ponder]);
    assert.equal(await query(engine, "fen"), position.fen);
  }
});

test("UCI MultiPV uses distinct filtered moves and sends replayable PVs and ponder move", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  const position = { fen: startFen };
  await ready(engine, ["setoption name Threads value 1", "setoption name MultiPV value 2", "position startpos"]);
  const filter = ["b1c3", "a2a5"];
  const lines = await engine.command(`go depth 2 searchmoves ${filter.join(" ")}`, bestLine);
  const { move, ponder } = ordinaryMove(lines, filter);
  const pv = new Map();
  for (const line of lines) {
    const match = line.match(/^info depth 2\b.*\bmultipv ([12])\b.*\bscore (?:mate|cp) -?\d+\b.*\bpv (.+)$/);
    if (match) pv.set(Number(match[1]), match[2].split(/\s+/));
  }
  assert.equal(pv.size, 2, lines.join("\n"));
  assert.deepEqual([pv.get(1)[0], pv.get(2)[0]].sort(), filter.sort());
  assert.equal(move, pv.get(1)[0]);
  for (const actions of pv.values()) await replay(rules, position, actions);
  if (ponder) await replay(rules, position, [move, ponder]);
  assert.equal(await query(engine, "fen"), startFen);
});

test("search recognises a hanging queen instead of choosing a losing check", async t => {
  const engine = launch(t);
  const fen = "9k/Q9/55/55/55/55/55/55/1P8/K9 w - - - 0 1";
  const lines = await engine.command(`position fen ${fen}\ngo depth 3 searchmoves a9j9 a9b9`, bestLine);
  assert.equal(ordinaryMove(lines, ["a9j9", "a9b9"]).move, "a9b9");
});

test("search looks past the queen shuffle", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  await ready(engine, ["setoption name Threads value 1"]);

  // Start just after 33.d5, then replay two laps and the start of the third.
  const fen = "1r8/2k3p2p/2t7/3r1n1p2/pp3P4/3P2P1P1/1QP1q5/7N2/P6PK1/1R3T3R b - - - 0 33";
  const lap = ["e4i4", "i2h1", "i4e4", "h1i2"];
  const root = await install(rules, { fen }, [...lap, ...lap, "e4i4", "i2h1"]);
  assert.equal(root.result, null);

  const shuffle = await engine.command("go depth 12 searchmoves i4e4", bestLine);
  score(shuffle, /^info depth 12\b.*\bscore cp -[1-9]\d*\b/);
  const lines = await engine.command("go depth 12", bestLine);
  assert.notEqual(ordinaryMove(lines, root.legal).move, "i4e4");
});

test("repeating queen checks do not score as a Black advantage", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  await ready(engine, ["setoption name Threads value 1"]);

  // From ply 213 of 2027-01-01_19-00-33.royal100, replay both checking laps.
  const fen = "55/pp8/2p3Q3/8k1/4N5/3P5P/6p1P1/6qn2/55/1K8 b - - - 21 107";
  const prefix = ["g3b3", "b1c1", "b3c3", "c1b1", "c3b3", "b1a1", "b3a3", "a1b1", "a3b3", "b1a1"];
  const root = await install(rules, { fen }, prefix);
  assert.equal(root.result, null);
  assert.ok(root.legal.includes("b3a3"));
  const lines = await engine.command("go depth 12", bestLine);
  score(lines, /^info depth 12\b.*\bscore cp 0\b/);
  assert.notEqual(ordinaryMove(lines, root.legal).move, "b3a3");

  // After the other half of the shuffle, Black should also vary its move.
  const next = await install(rules, { fen }, [...prefix, "b3a3", "a1b1"]);
  const progress = await engine.command("go depth 12", bestLine);
  assert.notEqual(ordinaryMove(progress, next.legal).move, "a3b3");
});

test("search finds mate on the 100th halfmove for both colours", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  for (const [fen, action, side] of [
    ["9k/7K2/7N2/6N3/55/55/55/55/55/55 w - - - 99 1", "g7i8", "white"],
    ["55/55/55/55/55/55/6n3/7n2/7k2/9K b - - - 99 1", "g4i3", "black"],
  ]) {
    const root = await install(rules, { fen }, []);
    const lines = await engine.command("go depth 2", bestLine);
    assert.equal(ordinaryMove(lines, root.legal).move, action);
    score(lines, /\bscore mate 1\b/);
    const end = await install(rules, { fen }, [action]);
    assert.equal(end.halfMoves, 100);
    assert.deepEqual(end.result, win(side));
    const finished = await engine.command("go depth 1", bestLine);
    assert.match(finished.at(-1), noMove);
    score(finished, /\bscore mate 0\b/);
  }
});

test("search distinguishes a forced rook mate from the same ending one halfmove too late", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  const board = "55/55/4r3k1/55/55/55/5K4/55/55/55 w - - -";
  for (const [half, expected] of [[64, /\bscore mate -18\b/], [65, /\bscore cp 0\b/]]) {
    const root = await install(rules, { fen: `${board} ${half} 124` }, []);
    const lines = await engine.command("go depth 1", bestLine);
    ordinaryMove(lines, root.legal);
    score(lines, expected);
  }
});

test("search on drawn roots returns no move and a zero score", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  for (const [fen, reason] of [
    ["9k/55/55/55/55/55/55/1q8/55/K9 w - - - 100 1", "Stalemate"],
    ["9k/55/55/55/55/55/55/55/55/K9 w - - - 0 1", "InsufficientMaterial"],
    ["55/55/55/55/55/55/6NK1k/55/55/55 b - - - 0 112", "InsufficientMaterial"],
    [startFen.replace("0 1", "100 1"), "FiftyMoves"],
  ]) {
    const root = await install(rules, { fen }, []);
    assert.deepEqual(root.result, draw(reason));
    if (reason === "InsufficientMaterial") {
      assert.equal(await query(engine, "valid_moves"), "insufficient_material");
    }
    const lines = await engine.command("go depth 1", bestLine);
    assert.match(lines.at(-1), noMove);
    score(lines, /\bscore cp 0\b/);
  }
});

test("pending search: filter choices, send a legal same-side reply, and omit replies after mate", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  const block = coronations[4];
  const position = { fen: block.startFen };
  const root = await install(rules, position, [block.capture]);
  assert.deepEqual(root.legal, ["accept", "decline"]);
  assert.equal(await query(engine, "fen"), block.captureFen);
  assert.equal((await engine.command("go depth 1 searchmoves a9j9", bestLine)).at(-1), "error invalid_filter");
  for (const filter of ["", " searchmoves accept"]) {
    const lines = await engine.command(`go depth 2${filter}`, bestLine);
    assert.equal(lines.at(-1), "bestchoice accept reply a9j9");
    const { states } = await replay(rules, position, [block.capture, "accept", "a9j9"]);
    assert.equal(states[2].turn, "black");
    assert.equal(states[3].turn, "white");
  }
  const forced = await engine.command("go depth 2 searchmoves decline", bestLine);
  assert.equal(forced.at(-1), "bestchoice decline");
  score(forced, /\bscore mate 0\b/);
  assert.equal(await query(engine, "fen"), root.fen);

  // The pending flag is absent from FEN; install must restore the context.
  const restored = await install(rules, { fen: root.fen, pending: root.pending }, []);
  sameState(restored, root);
  const interrupted = await engine.command("go infinite\nstop", bestLine);
  assert.match(interrupted.at(-1), /^bestchoice (?:accept(?: reply a9j9)?|decline)$/);

  const bothMated = coronations[5];
  await install(rules, { fen: bothMated.startFen }, [bothMated.capture]);
  const lines = await engine.command("go depth 1", bestLine);
  assert.match(lines.at(-1), /^bestchoice (?:accept|decline)$/);
  score(lines, /\bscore mate 0\b/);
});

test("search PV contains an in-line coronation action without counting it as a ply", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  const fixture = coronations[4];
  const position = { fen: fixture.startFen };
  await install(rules, position, []);
  const lines = await engine.command(`go depth 2 searchmoves ${fixture.capture}`, bestLine);
  assert.equal(ordinaryMove(lines, [fixture.capture]).move, fixture.capture);
  const expected = [fixture.capture, "accept", "a9j9"];
  const pv = lines.find(line => line.includes(` pv ${expected.join(" ")}`));
  assert.ok(pv, lines.join("\n"));
  await replayPV(engine, rules, position, pv);
});

test("UCI: node, move-time and clock budgets return legal moves; infinite and ponder wait for commands", async t => {
  const engine = launch(t);
  const rules = rulesClient(engine, true);
  const root = await install(rules, { fen: startFen }, []);
  await ready(engine, ["setoption name Threads value 2"]);
  for (const limits of ["nodes 500", "movetime 30", "wtime 1000 btime 1000 winc 10 binc 10 movestogo 20"]) {
    const lines = await engine.command(`go ${limits}`, bestLine);
    ordinaryMove(lines, root.legal);
  }
  for (const [limits, finish] of [["infinite", "stop"], ["ponder depth 1", "ponderhit"]]) {
    const started = await engine.command(`go ${limits}`, /^(?:info depth \d+|bestmove\b|bestchoice\b)/);
    assert.match(started.at(-1), /^info depth \d+/);
    const waiting = await ready(engine);
    assert.ok(waiting.every(line => !bestLine.test(line)), waiting.join("\n"));
    ordinaryMove(await engine.command(finish, bestLine), root.legal);
    assert.ok((await ready(engine)).every(line => !bestLine.test(line)), "duplicate search completion");
  }
  assert.equal(await query(engine, "fen"), startFen);
  ordinaryMove(await engine.command("go depth 1", bestLine), root.legal);
});
