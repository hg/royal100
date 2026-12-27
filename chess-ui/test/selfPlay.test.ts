import assert from "node:assert/strict";
import { test } from "node:test";
import { findLoops } from "../scripts/self-play.mjs";

const start = "p0 w - - - 0 1";

function fenAt(id: string, halfMoves = 0) {
  return `${id} w - - - ${halfMoves} 1`;
}

function move(fen: string, from: string, to: string, color = "white", role = "k-piece") {
  return { fen, from, to, color, piece: { color, role } };
}

test("the same king shuffle is ignored with bare kings and detected with an extra piece", () => {
  for (const [rank, positions, shuffles] of [["55", 0, 0], ["4N5", 1, 2]] as const) {
    const endingStart = `55/9k/55/55/${rank}/55/55/55/55/K9 w - - - 92 47`;
    const cycle = [
      [`55/9k/55/55/${rank}/55/55/55/K9/55 b`, "a1", "a2", "white"],
      [`55/55/9k/55/${rank}/55/55/55/K9/55 w`, "j9", "j8", "black"],
      [`55/55/9k/55/${rank}/55/55/55/55/K9 b`, "a2", "a1", "white"],
      [`55/9k/55/55/${rank}/55/55/55/55/K9 w`, "j8", "j9", "black"],
    ] as const;
    const moves = [...cycle, ...cycle].map(([position, from, to, color], i) => {
      const fen = `${position} - - - ${93 + i} ${47 + Math.floor((i + 1) / 2)}`;
      return move(fen, from, to, color);
    });
    const loops = findLoops(endingStart, moves);
    assert.equal(loops.positions.length, positions);
    assert.equal(loops.shuffles.length, shuffles);
  }
});

test("loops count repeated positions in the reversible stretch regardless of counters", () => {
  const moves = [
    move(fenAt("p1", 0), "a1", "a2"),
    move(fenAt("p2", 1), "a2", "a3"),
    move(fenAt("p1", 2), "a3", "a4"),
    move(fenAt("p2", 3), "a4", "a5"),
    move(fenAt("p1", 5), "a5", "a6"),
  ];
  const loops = findLoops(start, moves);
  assert.deepEqual(loops.positions, [{ fen: "p1 w - - -", plies: [1, 3, 5] }]);
});

test("positions before the last irreversible move do not count", () => {
  const moves = [
    move(fenAt("p1"), "a1", "a2"),
    move(fenAt("p2"), "a2", "a3"),
    move(fenAt("p1"), "a3", "a4"),
    move(fenAt("p3"), "a4", "a5"),
    move(fenAt("p1"), "a5", "a6"),
    move(fenAt("p4"), "a6", "a7"),
    move(fenAt("p1"), "a7", "a8"),
    move(fenAt("end", 4), "a8", "a9"),
  ];
  assert.deepEqual(findLoops(start, moves).positions, []);

  moves[moves.length - 1] = move(fenAt("end", 8), "a8", "a9");
  assert.deepEqual(findLoops(start, moves).positions, [{ fen: "p1 w - - -", plies: [1, 3, 5, 7] }]);
});

test("shuffle detection keeps sustained back-and-forth movement", () => {
  const moves = [
    move(fenAt("w1"), "a1", "a2"),
    move(fenAt("b1"), "b1", "c1", "black"),
    move(fenAt("w2"), "a2", "a3"),
    move(fenAt("b2"), "c1", "b1", "black"),
    move(fenAt("w3"), "a3", "a4"),
    move(fenAt("b3"), "b1", "c1", "black"),
    move(fenAt("w4"), "a4", "a5"),
    move(fenAt("b4", 8), "c1", "b1", "black"),
  ];
  const loops = findLoops(start, moves);
  assert.deepEqual(loops.positions, []);
  assert.deepEqual(loops.shuffles, [{
    color: "black", piece: "k-piece", squares: ["b1", "c1"],
    forward: [2, 6], back: [4, 8],
  }]);
});

test("a shuffle may contain another move but scattered revisits are ignored", () => {
  const interrupted = [
    move(fenAt("w1"), "a1", "a2"),
    move(fenAt("b1"), "b1", "c1", "black"),
    move(fenAt("w2"), "a2", "a3"),
    move(fenAt("b2"), "c1", "b1", "black"),
    move(fenAt("w3"), "a3", "a4"),
    move(fenAt("b3"), "a2", "a3", "black", "p-piece"),
    move(fenAt("w4"), "a4", "a5"),
    move(fenAt("b4"), "b1", "c1", "black"),
    move(fenAt("w5"), "a5", "a6"),
    move(fenAt("b5", 10), "c1", "b1", "black"),
  ];
  assert.equal(findLoops(start, interrupted).shuffles.length, 1);

  const scattered = [
    move(fenAt("w1"), "a1", "a2"),
    move(fenAt("b1"), "b1", "c1", "black"),
    move(fenAt("w2"), "a2", "a3"),
    move(fenAt("b2"), "c1", "b1", "black"),
    move(fenAt("w3"), "a3", "a4"),
    move(fenAt("b3"), "c2", "d2", "black", "p-piece"),
    move(fenAt("w4"), "a4", "a5"),
    move(fenAt("b4"), "e2", "f2", "black", "p-piece"),
    move(fenAt("w5"), "a5", "a6"),
    move(fenAt("b5"), "g2", "h2", "black", "p-piece"),
    move(fenAt("w6"), "a6", "a7"),
    move(fenAt("b6"), "i2", "j2", "black", "p-piece"),
    move(fenAt("w7"), "a7", "a8"),
    move(fenAt("b7"), "c3", "d3", "black", "p-piece"),
    move(fenAt("w8"), "a8", "a9"),
    move(fenAt("b8"), "e3", "f3", "black", "p-piece"),
    move(fenAt("w9"), "b1", "b2"),
    move(fenAt("b9"), "b1", "c1", "black"),
    move(fenAt("w10"), "b2", "b3"),
    move(fenAt("b10", 20), "c1", "b1", "black"),
  ];
  assert.equal(findLoops(start, scattered).shuffles.length, 0);
});
