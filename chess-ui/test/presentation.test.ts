import assert from "node:assert/strict";
import { test } from "node:test";
import { DrawReason, StateType, WinReason } from "../src/game/game.ts";
import { en } from "../src/i18n/en.ts";
import { ru } from "../src/i18n/ru.ts";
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
  for (const [messages, white, black, draw, wins, draws] of [
    [en, "White wins", "Black wins", "Draw",
      ["checkmate", "time ran out", "resignation"], ["by agreement", "stalemate", "50-move rule", "insufficient material"]],
    [ru, "Белые победили", "Чёрные победили", "Ничья",
      ["мат", "закончилось время", "сдача"], ["по соглашению игроков", "пат", "правило 50 ходов", "недостаточно фигур для мата"]],
  ] as const) {
    assert.deepEqual(formatGameResult({ state: StateType.Playing }, messages), { message: "", reason: "" });
    for (const [index, reason] of [WinReason.Mate, WinReason.Timeout, WinReason.Resign].entries()) {
      assert.deepEqual(formatGameResult({ state: StateType.Win, side: "white", reason }, messages), { message: white, reason: wins[index] });
      assert.deepEqual(formatGameResult({ state: StateType.Win, side: "black", reason }, messages), { message: black, reason: wins[index] });
    }
    for (const [index, reason] of Object.values(DrawReason).entries()) {
      assert.deepEqual(formatGameResult({ state: StateType.Draw, reason }, messages), { message: draw, reason: draws[index] });
    }
  }
});

test("score display handles signed percentages and localized mate-count forms", () => {
  assert.equal(formatScore({ type: ScoreType.Chances, value: 0 }, ru), "0%");
  assert.equal(formatScore({ type: ScoreType.Chances, value: 20 }, ru), "+20%");
  assert.equal(formatScore({ type: ScoreType.Chances, value: -20 }, en), "−20%");
  assert.equal(formatScore({ type: ScoreType.Mate, value: -1 }, ru), "мат в 1 ход");
  assert.equal(formatScore({ type: ScoreType.Mate, value: 11 }, ru), "мат в 11 ходов");
  assert.equal(formatScore({ type: ScoreType.Mate, value: 21 }, ru), "мат в 21 ход");
  assert.equal(formatScore({ type: ScoreType.Mate, value: 24 }, ru), "мат в 24 хода");
  assert.equal(formatScore({ type: ScoreType.Mate, value: -1 }, en), "mate in 1 move");
  assert.equal(formatScore({ type: ScoreType.Mate, value: 21 }, en), "mate in 21 moves");
});
