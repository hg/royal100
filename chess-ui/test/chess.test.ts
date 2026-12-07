import assert from "node:assert/strict";
import { test } from "node:test";
import { fenToString, fixBoardFen } from "../src/game/engine.ts";
import { checkScore, parseBestMove, parseCheckersResponse, parseFen, parseFenResponse, parseValidMoves, ScoreType, validateFen } from "../src/utils/chess.ts";
import { fens } from "../src/utils/consts.ts";
import { generate960 } from "../src/utils/variants.ts";

test("FEN parsing round-trips turn, castling, coronation rights, en passant and counters", () => {
  const fen = `${fens.start.split(" ")[0]} b Kq s f2f5 17 32`;
  const position = parseFen(fen);
  assert.equal(position.color, "black");
  assert.deepEqual(position.castling, { white: { K: true, Q: false }, black: { K: false, Q: true } });
  assert.deepEqual(position.princess, { white: false, black: true });
  assert.deepEqual(position.enPassant, { from: "f2", to: "f5" });
  assert.equal(position.halfMoves, 17);
  assert.equal(position.fullMoves, 32);
  assert.equal(fenToString(position), fen);
  assert.equal(fixBoardFen("10/3P6/10"), "55/3P6/55");
  assert.equal(validateFen(fen), true);
  assert.equal(validateFen("55/55/55/55/55/55/55/55/55/K9"), false);
});

test("engine replies preserve rank ten and coronation prefixes and reject diagnostic text", () => {
  assert.deepEqual(parseBestMove("bestmove Kb10a9 ponder e3e4"), {
    from: "b:", to: "a9", coronation: "K", promotion: "",
  });
  assert.deepEqual(parseBestMove("bestmove b9a10r"), {
    from: "b9", to: "a:", coronation: "", promotion: "r",
  });
  for (const line of ["diagnostic bestmove a1a2", "bestmove a10b11", "bestmove b9a100", "bestmove (none)"]) {
    assert.equal(parseBestMove(line), undefined);
  }
  assert.deepEqual(parseCheckersResponse("checkers:"), []);
  assert.deepEqual(parseCheckersResponse("checkers: a10 j9 k6 a00"), ["a:", "j9"]);
  assert.equal(parseCheckersResponse("info string checkers: a1"), undefined);
  assert.equal(parseFenResponse("diagnostic fen: invalid"), undefined);
});

test("legal move lists deduplicate promotion destinations and preserve source alternatives", () => {
  assert.deepEqual(parseValidMoves("valid_moves: b9a10q b9a10r b9a10q Qc8c7 Kd4d5 b1c3 d1c3"), {
    destinations: { b9: ["a:"], c8: ["c7"], d4: ["d5"], b1: ["c3"], d1: ["c3"] },
    promotions: { "b9a:": ["q", "r"] },
  });
  assert.deepEqual(parseValidMoves("valid_moves:"), { destinations: {}, promotions: {} });
  assert.deepEqual(parseValidMoves("valid_moves: mate"), { destinations: {}, promotions: {}, mate: true });
  assert.equal(parseValidMoves("info string valid_moves: e1e2"), undefined);
});

test("engine evaluations distinguish mate from opponent advantage", () => {
  assert.deepEqual(checkScore("info depth 5 score mate -2"), { type: ScoreType.Mate, value: -2 });
  assert.deepEqual(checkScore("info depth 5 score cp 0"), { type: ScoreType.Chances, value: 0 });
  assert.deepEqual(checkScore("info depth 5 score cp 100"), { type: ScoreType.Chances, value: 20 });
  assert.deepEqual(checkScore("info depth 5 score cp -100"), { type: ScoreType.Chances, value: -20 });
  assert.equal(checkScore("score cp 100"), undefined);
});

test("Royal 960 produces varied legal back ranks with castling and both coronations available", (t) => {
  let seed = 0x19771203;
  t.mock.method(Math, "random", () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / (2 ** 32);
  });
  const positions = new Set<string>();
  for (let i = 0; i < 100; i++) {
    const fen = generate960();
    const [placement, fields] = [fen.split(" ")[0], fen.slice(fen.indexOf(" ") + 1)];
    const ranks = placement.split("/");
    positions.add(fen);
    assert.equal(fields, "w KQkq Ss - 0 1");
    assert.deepEqual(ranks.slice(1, -1), ["pppppppppp", "55", "55", "55", "55", "55", "55", "PPPPPPPPPP"]);
    for (const unnormalized of [ranks[0], ranks[9]]) {
      const rank = unnormalized.toLowerCase();
      assert.deepEqual([...rank].sort(), [..."bbknnqrrst"]);
      assert.ok(rank.indexOf("r") < rank.indexOf("k") && rank.indexOf("k") < rank.lastIndexOf("r"));
      assert.notEqual(rank.indexOf("b") % 2, rank.lastIndexOf("b") % 2);
      assert.equal(rank.indexOf("q") % 2, 1);
      assert.equal(rank.indexOf("s") % 2, 1);
    }
  }
  assert.ok(positions.size >= 95);
});
