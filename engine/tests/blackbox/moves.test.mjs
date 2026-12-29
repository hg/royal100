import assert from "node:assert/strict";
import { test } from "node:test";
import { errorCode, legal, sameState, startFen, state, transition, worker } from "./engine.mjs";
import {
  blackPromotionFen, castleFen, doubleCheckFen, enPassantFen,
  innerRookFen, royalWallFen, successionFen,
} from "./positions.mjs";

test("opening: exact legal list on the 10×10 board", async t => {
  const { rules } = await worker(t);
  const s = await state(rules, "inspect", { fen: startFen });
  legal(s, [
    ...Array.from("abcdefghij").flatMap(file => [3, 4, 5].map(rank => `${file}2${file}${rank}`)),
    "b1a3", "b1c3", "i1h3", "i1j3",
  ]);
  assert.equal(s.fen, startFen);
  assert.deepEqual(s.checkers, []);
  assert.equal(s.pending, null);
  assert.equal(s.record, null);
  assert.equal(s.result, null);
  sameState(await state(rules, "verify", { fen: startFen }), s);
});

test("pawns: three from the second rank, two from the third, and no jumping or edge wrap", async t => {
  const { rules } = await worker(t);
  const fen = "9k/55/55/55/55/4p5/3p6/2P7/PP1PP5/K9 w - - - 37 7";
  legal(await state(rules, "inspect", { fen }), [
    "a1b1", "a2a3", "a2a4", "a2a5", "b2b3", "b2b4", "b2b5",
    "c3c4", "c3c5", "c3d4", "d2d3", "e2e3", "e2e4",
  ]);
  await transition(rules, { fen }, "c3d4",
    "9k/55/55/55/55/4p5/3P6/55/PP1PP5/K9 b - - - 0 7", { moving: "P", captured: "p" });
  for (const action of ["c3c6", "d2d4", "e2e5", "a2j3"]) {
    await errorCode(rules, { op: "apply", position: { fen }, action }, "illegal_action");
  }
});

test("promotion: every quiet and capture promotion is available for both colours", async t => {
  const { rules } = await worker(t);
  for (const { fen, from, targets, king, moving, victim, endFen } of [
    {
      fen: "1r7k/P9/55/55/55/55/55/55/55/K9 w - - - 12 3",
      from: "a9", targets: ["a10", "b10"], king: "a1a2", moving: "P", victim: "r",
      endFen: row => `${row}7k/55/55/55/55/55/55/55/55/K9 b - - - 0 3`,
    },
    {
      fen: blackPromotionFen,
      from: "a2", targets: ["a1", "b1"], king: "a10a9", moving: "p", victim: "R",
      endFen: row => `k9/55/55/55/55/55/55/55/55/${row}7K w - - - 0 4`,
    },
  ]) {
    const promotions = ["q", "r", "b", "n"];
    legal(await state(rules, "inspect", { fen }), [
      king, ...targets.flatMap(to => promotions.map(piece => `${from}${to}${piece}`)),
    ]);
    for (const [index, to] of targets.entries()) {
      for (const promotion of promotions) {
        const piece = moving === "P" ? promotion.toUpperCase() : promotion;
        const row = index ? `1${piece}` : `${piece}${victim}`;
        const s = await transition(rules, { fen }, `${from}${to}${promotion}`, endFen(row), {
          moving, captured: index ? victim : null, promotion,
        });
        assert.deepEqual(s.checkers, index && ["q", "r"].includes(promotion) ? [to] : []);
      }
    }
    for (const suffix of ["", "s", "t", "Q"]) {
      await errorCode(rules, { op: "apply", position: { fen }, action: from + targets[0] + suffix },
        "illegal_action");
    }
  }
});

test("en passant: a triple push opens two crossed squares on either edge and expires after one turn", async t => {
  const { rules } = await worker(t);
  const whitePush = "9k/55/55/55/55/1p8/1p8/55/P9/K9 w - - - 12 7";
  const white = await transition(rules, { fen: whitePush }, "a2a5", enPassantFen,
    { moving: "P", captured: null });
  legal(white, ["b4a3", "b4b3", "b5a4", "j10i10", "j10i9", "j10j9"]);
  await transition(rules, white, "b4a3", "9k/55/55/55/55/1p8/55/p9/55/K9 w - - - 0 8",
    { moving: "p", captured: "P" });
  await transition(rules, white, "b5a4", "9k/55/55/55/55/55/pp8/55/55/K9 w - - - 0 8",
    { moving: "p", captured: "P" });
  const expired = await transition(rules, white, "j10i10", "8k1/55/55/55/55/Pp8/1p8/55/55/K9 w - - - 1 8",
    { moving: "k", captured: null });
  const afterWait = await state(rules, "apply", expired, "a1a2");
  for (const action of ["b4a3", "b5a4"]) {
    await errorCode(rules, { op: "apply", position: afterWait, action }, "illegal_action");
  }

  const blackPush = "9k/9p/55/8P1/8P1/55/55/55/55/K9 b - - - 12 7";
  const black = await transition(rules, { fen: blackPush }, "j9j6",
    "9k/55/55/8P1/8Pp/55/55/55/55/K9 w - - j9j6 0 8", { moving: "p", captured: null });
  await transition(rules, black, "i7j8", "9k/55/9P/55/8P1/55/55/55/55/K9 b - - - 0 8",
    { moving: "P", captured: "p" });
  await transition(rules, black, "i6j7", "9k/55/55/8PP/55/55/55/55/55/K9 b - - - 0 8",
    { moving: "P", captured: "p" });
});

test("en passant: cannot open a rook attack on your king, can remove a checking pawn", async t => {
  const { rules } = await worker(t);
  const pinned = await transition(rules, { fen: "55/55/55/55/55/kp7R/55/55/2P7/K9 w - - - 0 1" },
    "c2c5", "55/55/55/55/55/kpP6R/55/55/55/K9 b - - - 0 1", { moving: "P", captured: null });
  await errorCode(rules, { op: "apply", position: pinned, action: "b5c4" }, "illegal_action");
  const check = await transition(rules, { fen: "55/55/55/55/3k6/1p8/55/55/2P7/K9 w - - - 0 1" },
    "c2c5", "55/55/55/55/3k6/1pP7/55/55/55/K9 b - - c2c5 0 1", { moving: "P", captured: null });
  assert.deepEqual(check.checkers, ["c5"]);
  const evaded = await transition(rules, check, "b5c4", "55/55/55/55/3k6/55/2p7/55/55/K9 w - - - 0 2",
    { moving: "p", captured: "P" });
  assert.deepEqual(evaded.checkers, []);

  const doublePush = await transition(rules, { fen: "9k/55/55/55/55/1p8/55/P9/55/K9 w - - - 8 6" },
    "a3a5", "9k/55/55/55/55/Pp8/55/55/55/K9 b - - a3a5 0 6", { moving: "P", captured: null });
  await transition(rules, doublePush, "b5a4", "9k/55/55/55/55/55/p9/55/55/K9 w - - - 0 7",
    { moving: "p", captured: "P" });
});

test("royals: one- and two-step moves, diagonal midpoints and orthogonal walls", async t => {
  const { rules } = await worker(t);
  for (const royal of ["T", "S"]) {
    const inspect = row => state(rules, "inspect", { fen: `9k/55/55/55/${row}/55/55/K9 w - - - 0 1` });
    const open = [
      "e5c3", "e5c5", "e5c7", "e5d4", "e5d5", "e5d6", "e5e3", "e5e4", "e5e6",
      "e5e7", "e5f4", "e5f5", "e5f6", "e5g3", "e5g5", "e5g7",
    ];
    legal(await inspect(`55/4${royal}5/55`), open, "e5");
    legal(await inspect(`55/4${royal}P4/55`), open.filter(move => move !== "e5f5"), "e5");
    legal(await inspect(`5P4/4${royal}P4/5P4`), open.filter(move => !move.startsWith("e5f")
      && !move.startsWith("e5g")), "e5");
    const edge = await state(rules, "inspect", { fen: `${royal}8k/55/55/55/55/55/55/55/55/K9 w - - - 0 1` });
    legal(edge, ["a10a8", "a10a9", "a10b10", "a10b9", "a10c10", "a10c8"], "a10");
  }
});

test("check evasions: a royal wall can be closed, a pinned rook stays on file, and double check forces the king", async t => {
  const { rules } = await worker(t);
  const wall = await state(rules, "inspect", { fen: royalWallFen });
  assert.deepEqual(wall.checkers, ["e7"]);
  legal(wall, ["c5e6", "d6e7", "e5d4", "e5d5", "e5e4", "e5f4", "e5f5", "f6e7"]);
  const closed = await transition(rules, wall, "c5e6", "9k/55/55/4s5/3PNP4/4K5/55/55/55/55 b - - - 1 1",
    { moving: "N", captured: null });
  assert.deepEqual(closed.checkers, []);

  const pin = await state(rules, "inspect", { fen: "4r4k/55/55/55/55/55/55/55/4R5/4K5 w - - - 0 1" });
  assert.deepEqual(pin.checkers, []);
  legal(pin, [3, 4, 5, 6, 7, 8, 9, 10].map(rank => `e2e${rank}`), "e2");

  const double = await state(rules, "verify", { fen: doubleCheckFen });
  assert.deepEqual([...double.checkers].sort(), ["a10", "c3"]);
  legal(double, ["a1b1"]);
});

test("succession: taking an attacked king is mandatory and the prince becomes king on its own square", async t => {
  const { rules } = await worker(t);
  for (const [fen, action, after, moving, captured, replies] of [
    [successionFen, "j9j10", "9R/55/55/55/55/k9/55/55/55/K9 b - - - 0 3", "R", "k",
      ["a5a4", "a5a6", "a5b4", "a5b5", "a5b6"]],
    ["9k/55/55/55/55/55/9T/55/r9/K9 b - - - 20 3", "a2a1",
      "9k/55/55/55/55/55/9K/55/55/r9 w - - - 0 4", "r", "K", ["j4i3", "j4i4", "j4i5", "j4j3", "j4j5"]],
  ]) {
    legal(await state(rules, "inspect", { fen }), [action]);
    legal(await transition(rules, { fen }, action, after, { moving, captured }), replies);
  }
  await errorCode(rules, { op: "apply", position: { fen: successionFen }, action: "a1a2" }, "illegal_action");
});

test("castling: both colours and flanks use rook-square actions and king-destination records", async t => {
  const { rules } = await worker(t);
  for (const [white, whiteBoard, whiteAlias, black, blackBoard, blackAlias] of [
    ["e1j1", "R5RK2", "e1h1", "e10a10", "2kr5r", "e10c10"],
    ["e1a1", "2KR5R", "e1c1", "e10j10", "r5rk2", "e10h10"],
  ]) {
    const s = await transition(rules, { fen: castleFen }, white,
      `r3k4r/55/55/55/55/55/55/55/55/${whiteBoard} b kq - - 18 9`,
      { moving: "K", captured: null, castle: whiteAlias });
    await transition(rules, s, black, `${blackBoard}/55/55/55/55/55/55/55/55/${whiteBoard} w - - - 19 10`,
      { moving: "k", captured: null, castle: blackAlias });
    await errorCode(rules, { op: "apply", position: { fen: castleFen }, action: whiteAlias }, "illegal_action");
  }
  await transition(rules, { fen: innerRookFen }, "d1h1", "k9/55/55/55/55/55/55/55/55/6RK1R b - - - 1 1",
    { moving: "K", captured: null, castle: "d1h1" });
  await errorCode(rules, { op: "apply", position: { fen: innerRookFen }, action: "d1j1" }, "illegal_action");
  await transition(rules, { fen: "8k1/55/55/55/55/55/55/55/55/7K1R w K - - 0 1" },
    "h1j1", "8k1/55/55/55/55/55/55/55/55/6RK2 b - - - 1 1", { moving: "K", captured: null, castle: "h1h1" });
});

test("castling: blocked or attacked paths, rook capture and rights that do not come back", async t => {
  const { rules } = await worker(t);
  for (const [fen, castles] of [
    ["5r2k1/55/55/55/55/55/55/55/55/R3K4R w KQ - - 0 1", ["e1a1"]],
    ["4r3k1/55/55/55/55/55/55/55/55/R3K4R w KQ - - 0 1", []],
    ["8k1/55/55/55/55/55/55/55/55/R1B1K2N1R w KQ - - 0 1", []],
  ]) {
    const s = await state(rules, "inspect", { fen });
    assert.deepEqual(s.legal.filter(move => move === "e1a1" || move === "e1j1"), castles);
  }
  const capture = await transition(rules, { fen: castleFen }, "a1a10",
    "R3k4r/55/55/55/55/55/55/55/55/4K4R b Kk - - 0 9", { moving: "R", captured: "r" });
  assert.deepEqual(capture.checkers, ["a10"]);
  const actions = ["a1a2", "e10e9", "a2a1", "e9e10"];
  const { states } = await rules({ op: "replay", position: { fen: castleFen }, actions });
  assert.equal(states.at(-1).fen, "r3k4r/55/55/55/55/55/55/55/55/R3K4R w K - - 21 11");
  assert.ok(states.at(-1).legal.includes("e1j1"));
  assert.ok(!states.at(-1).legal.includes("e1a1"));
});
