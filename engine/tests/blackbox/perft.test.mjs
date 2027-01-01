import assert from "node:assert/strict";
import { test } from "node:test";
import { launch, moveToken, startFen } from "./engine.mjs";
import {
  blackPromotionFen, castleFen, doubleCheckFen, enPassantFen,
  innerRookFen, royalWallFen, successionFen,
} from "./positions.mjs";

// Frozen counts from the reference executable. Divide entries cover branches
// whose counts could otherwise cancel each other out in a total.
const cases = [
  {
    name: "initial position",
    input: "startpos",
    fen: startFen,
    totals: [34, 1156, 42898, 1590379],
    branches: { a2a5: 44127, d2d5: 54032, g2g5: 57817, b1c3: 44167, i1h3: 44167 },
  },
  {
    name: "developed opening",
    input: "startpos moves e2e5 e9e6 b1c3 i10h8",
    fen: "rnbskqtb1r/pppp1ppppp/7n2/55/4p5/4P5/55/2N7/PPPP1PPPPP/R1BSKQTBNR w KQkq Ss - 2 3",
    totals: [42, 1724, 78076],
    branches: { d1f3: 2051, c3d5: 1926, f1a6: 2131, e1e2: 1559 },
  },
  {
    name: "both sides with castling rights",
    fen: castleFen,
    totals: [32, 875, 26920],
    branches: { e1h1: 867, e1c1: 803, a1a10: 111, j1j10: 108 },
  },
  {
    name: "Royal 960 inner rook",
    fen: innerRookFen,
    totals: [29, 81, 2802],
    branches: { d1h1: 87 },
  },
  {
    name: "two en passant targets",
    fen: enPassantFen,
    totals: [6, 20, 122, 614],
    divide: { b4b3: 61, b4a3: 36, b5a4: 64, j10i9: 195, j10j9: 129, j10i10: 129 },
  },
  {
    name: "black promotions",
    fen: blackPromotionFen,
    totals: [9, 92, 945],
    divide: { a2b1q: 60, a2b1r: 42, a2b1b: 36, a2b1n: 18,
      a2a1q: 234, a2a1r: 144, a2a1b: 190, a2a1n: 72, a10a9: 149 },
  },
  {
    name: "royal wall check evasions",
    fen: royalWallFen,
    // The reference missed d6xe7 and f6xe7 after c5e6 and each of Black's three king moves.
    totals: [8, 107, 1471],
    divide: { e5d4: 249, e5e4: 253, e5f4: 263, e5d5: 207, e5f5: 221, d6e7: 51, f6e7: 51, c5e6: 176 },
  },
  {
    name: "prince succession",
    fen: successionFen,
    totals: [1, 5, 105, 637],
    divide: { j9j10: 637 },
  },
  {
    name: "double check with a single legal evasion",
    fen: doubleCheckFen,
    totals: [1, 32, 611],
    divide: { a1b1: 611 },
  },
  {
    name: "checkmate has no leaves",
    fen: "55/55/55/55/55/55/55/2k7/1q8/K9 w - - - 0 1",
    totals: [0, 0],
    divide: {},
  },
];

for (const { name, input, fen, totals, branches, divide } of cases) {
  test(`perft: ${name}`, async t => {
    const engine = launch(t);
    const set = input ?? `fen ${fen}`;
    assert.equal((await engine.command(`position ${set}\nfen`, /^fen: /)).at(-1), `fen: ${fen}`);
    for (const [index, expected] of totals.entries()) {
      const depth = index + 1;
      const lines = await engine.command(`go perft ${depth}`, /^Nodes searched:/);
      assert.match(lines.at(-1), /^Nodes searched:\s+\d+$/);
      assert.equal(Number(lines.pop().split(":")[1]), expected, `depth ${depth}`);
      const moves = {};
      for (const line of lines.filter(line => line.trim())) {
        const match = line.match(new RegExp(`^(${moveToken}):\\s+(\\d+)$`));
        assert.ok(match, `bad divide line: ${line}`);
        const [, move, count] = match;
        assert.ok(!Object.hasOwn(moves, move), `duplicate divide move: ${move}`);
        moves[move] = Number(count);
      }
      const counts = Object.values(moves);
      assert.equal(counts.length, totals[0], `root move count at depth ${depth}`);
      assert.equal(counts.reduce((sum, count) => sum + count, 0), expected, `divide sum at depth ${depth}`);
      if (depth === totals.length) {
        if (divide) assert.deepEqual(moves, divide);
        for (const [move, count] of Object.entries(branches ?? {})) assert.equal(moves[move], count, move);
      }
    }
    assert.equal((await engine.command("fen", /^fen: /)).at(-1), `fen: ${fen}`);
  });
}
