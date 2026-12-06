import { DrawReason, StateType, WinReason } from "../../game/game.ts";
import type { GameState } from "../../game/game.ts";
import { ScoreType } from "../../utils/chess.ts";
import type { Score } from "../../utils/chess.ts";
import { sign } from "../../utils/util.ts";

const winReasons = {
  [WinReason.Mate]: "мат",
  [WinReason.Timeout]: "закончилось время",
  [WinReason.Resign]: "сдача",
};

const drawReasons = {
  [DrawReason.Agreement]: "по соглашению игроков",
  [DrawReason.Stalemate]: "пат",
  [DrawReason.HalfMoves]: "50 полуходов",
};

export function formatGameResult(state: GameState) {
  if (state.state === StateType.Win) {
    return {
      message: state.side === "white" ? "Белые победили" : "Чёрные победили",
      reason: winReasons[state.reason],
    };
  }
  if (state.state === StateType.Draw) {
    return { message: "Ничья", reason: drawReasons[state.reason] };
  }
  return { message: "", reason: "" };
}

export function formatScore({ type, value }: Score): string {
  const abs = Math.abs(value);
  if (type !== ScoreType.Mate) {
    return `${sign(value)}${abs}%`;
  }
  const lastDigit = abs % 10;
  const lastTwoDigits = abs % 100;
  let unit = "ходов";
  if (lastTwoDigits < 11 || lastTwoDigits > 14) {
    if (lastDigit === 1) {
      unit = "ход";
    } else if (lastDigit >= 2 && lastDigit <= 4) {
      unit = "хода";
    }
  }
  return `мат в ${abs} ${unit}`;
}
