import { DrawReason, StateType, WinReason } from "../../game/game.ts";
import type { GameState } from "../../game/game.ts";
import type { Messages } from "../../i18n/en.ts";
import { ScoreType } from "../../utils/chess.ts";
import type { Score } from "../../utils/chess.ts";
import { sign } from "../../utils/util.ts";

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

export function formatScore({ type, value }: Score, { result }: Messages): string {
  const abs = Math.abs(value);
  if (type !== ScoreType.Mate) {
    return `${sign(value)}${abs}%`;
  }
  return result.mateIn(abs);
}
