import assert from "node:assert/strict";
import { test } from "node:test";
import { DrawReason, StateType, WinReason } from "../src/game/game.ts";
import { addSquareKey, inputSquare, squareKeys } from "../src/pages/ChessBoard/ControlPanel/squareInput.ts";
import { formatGameResult, formatScore } from "../src/pages/ChessBoard/format.ts";
import { formatMove } from "../src/pages/ChessBoard/MoveHistory/util.ts";
import { ScoreType } from "../src/utils/chess.ts";

test("square shortcuts accept either input order, preserve the first key and map zero to rank ten", () => {
  assert.equal(new Set(squareKeys).size, 20);
  const empty = {};
  assert.equal(addSquareKey(empty, "KeyK"), empty);
  assert.equal(addSquareKey(empty, "Numpad0"), empty);
  const file = addSquareKey(empty, "KeyJ");
  assert.equal(inputSquare(file), undefined);
  assert.equal(addSquareKey(file, "KeyA"), file);
  const complete = addSquareKey(file, "Digit0");
  assert.equal(inputSquare(complete), "j:");
  assert.equal(addSquareKey(complete, "Digit1"), complete);
  assert.equal(inputSquare(addSquareKey(addSquareKey(empty, "Digit2"), "KeyC")), "c2");
  assert.equal(formatMove("j:"), "j10");
  assert.equal(formatMove("c2"), "c2");
});

test("result messages cover both winners and every recorded reason", () => {
  assert.deepEqual(formatGameResult({ state: StateType.Playing }), { message: "", reason: "" });
  for (const [reason, label] of [
    [WinReason.Mate, "мат"], [WinReason.Timeout, "закончилось время"], [WinReason.Resign, "сдача"],
  ] as const) {
    assert.deepEqual(formatGameResult({ state: StateType.Win, side: "white", reason }), { message: "Белые победили", reason: label });
    assert.deepEqual(formatGameResult({ state: StateType.Win, side: "black", reason }), { message: "Чёрные победили", reason: label });
  }
  for (const [reason, label] of [
    [DrawReason.Agreement, "по соглашению игроков"], [DrawReason.Stalemate, "пат"], [DrawReason.HalfMoves, "50 полуходов"],
  ] as const) {
    assert.deepEqual(formatGameResult({ state: StateType.Draw, reason }), { message: "Ничья", reason: label });
  }
});

test("score display handles signed percentages and Russian mate-count forms", () => {
  assert.equal(formatScore({ type: ScoreType.Chances, value: 0 }), "0%");
  assert.equal(formatScore({ type: ScoreType.Chances, value: 20 }), "+20%");
  assert.equal(formatScore({ type: ScoreType.Chances, value: -20 }), "−20%");
  assert.equal(formatScore({ type: ScoreType.Mate, value: -1 }), "мат в 1 ход");
  assert.equal(formatScore({ type: ScoreType.Mate, value: 11 }), "мат в 11 ходов");
  assert.equal(formatScore({ type: ScoreType.Mate, value: 21 }), "мат в 21 ход");
  assert.equal(formatScore({ type: ScoreType.Mate, value: 24 }), "мат в 24 хода");
});
