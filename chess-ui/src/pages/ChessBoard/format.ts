import { DrawReason, StateType, WinReason } from "../../game/game.ts";
import type { GameState } from "../../game/game.ts";
import type { Messages } from "../../i18n/en.ts";
import { ScoreType } from "../../utils/chess.ts";
import type { Score } from "../../utils/chess.ts";
import { clamp } from "../../utils/util.ts";

const winReasons = {
  [WinReason.Mate]: "checkmate",
  [WinReason.Timeout]: "timeout",
  [WinReason.Resign]: "resignation",
} as const;

const drawReasons = {
  [DrawReason.Agreement]: "agreement",
  [DrawReason.Stalemate]: "stalemate",
  [DrawReason.HalfMoves]: "halfMoveLimit",
  [DrawReason.InsufficientMaterial]: "insufficientMaterial",
} as const;

export function formatGameResult(state: GameState, { result }: Messages) {
  if (state.state === StateType.Win) {
    return {
      message: result.win[state.side],
      reason: result[winReasons[state.reason]],
    };
  }
  if (state.state === StateType.Draw) {
    return { message: result.draw, reason: result[drawReasons[state.reason]] };
  }
  return { message: "", reason: "" };
}

export function formatEvaluation({ type, value }: Score, { board, result }: Messages) {
  if (type === ScoreType.Chances && value === 0) {
    return { balance: 0, label: board.evenPosition };
  }

  const blackLeads = value < 0 || Object.is(value, -0);
  const strength = type === ScoreType.Mate ? 100 : clamp(Math.abs(value), 0, 100);
  const detail = type === ScoreType.Mate ? result.mateIn(Math.abs(value)) : `${strength}%`;
  const lead = board.evaluationLead[blackLeads ? "black" : "white"];
  return { balance: blackLeads ? strength : -strength, label: `${lead} · ${detail}` };
}
