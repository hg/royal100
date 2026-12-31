import type { Color, FEN, Key, Piece } from "chessgroundx/types";
import { depth } from "../utils/consts.ts";

export const OpponentType = {
  Computer: "Computer",
  Human: "Human",
  Auto: "Auto",
} as const;
export type OpponentType = (typeof OpponentType)[keyof typeof OpponentType];

export const UndoMove = {
  None: "None",
  Single: "Single",
  Full: "Full",
} as const;
export type UndoMove = (typeof UndoMove)[keyof typeof UndoMove];

// Human-friendly search-time presets in seconds. Zero removes the cap.
export const moveTimeOptions = [
  0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600,
] as const;

export const moveTimeRange = {
  min: 0.01,
  max: moveTimeOptions[moveTimeOptions.length - 1],
  default: 1,
  unlimited: 0,
} as const;

export function roundMoveTime(seconds: number): number {
  return Math.max(moveTimeRange.min, Math.round(seconds * 100) / 100);
}

export function formatMoveTime(
  seconds: number,
  units: { seconds: string; minutes: string; unlimited: string },
  locale?: string,
): string {
  if (seconds === moveTimeRange.unlimited) return units.unlimited;
  if (seconds >= 60 && seconds % 60 === 0) {
    const minutes = (seconds / 60).toLocaleString(locale, { maximumFractionDigits: 2 });
    return `${minutes} ${units.minutes}`;
  }
  const value = seconds.toLocaleString(locale, { maximumFractionDigits: 2 });
  return `${value} ${units.seconds}`;
}

export interface GameConfig {
  opponent: OpponentType;
  depth: number;
  myColor: Color;
  fen?: FEN;
  totalTime: number;
  plyIncrement: number;
  plyTime?: number;
  undo: UndoMove;
  showAnalysis: boolean;
}

export const defaultConfig: GameConfig = {
  myColor: "white",
  depth: depth.max + 1, // Saved-game value for uncapped depth.
  totalTime: 600,
  plyIncrement: 10,
  plyTime: moveTimeRange.default,
  opponent: OpponentType.Computer,
  undo: UndoMove.Single,
  showAnalysis: true,
};

export interface Move {
  color: Color;
  from: Key;
  to: Key;
  captured?: Piece;
  check: boolean;
  mate: boolean;
  piece: Piece;
  fen: string;
  coronationPosition?: string;
  action?: string;
  decision?: "pending" | "accepted" | "declined";
  capture?: { fen: string; check: boolean };
  sourceVersion?: 1;
}

export const StateType = {
  Paused: "Paused",
  Playing: "Playing",
  Win: "Win",
  Draw: "Draw",
} as const;

export type GameState =
  | { state: typeof StateType.Paused }
  | { state: typeof StateType.Playing }
  | { state: typeof StateType.Draw; reason: DrawReason }
  | { state: typeof StateType.Win; side: Color; reason: WinReason };

export const WinReason = {
  Mate: "Mate",
  Timeout: "Timeout",
  Resign: "Resign",
} as const;
export type WinReason = (typeof WinReason)[keyof typeof WinReason];

export const DrawReason = {
  Agreement: "Agreement",
  Stalemate: "Stalemate",
  HalfMoves: "HalfMoves",
  InsufficientMaterial: "InsufficientMaterial",
} as const;
export type DrawReason = (typeof DrawReason)[keyof typeof DrawReason];

export function isHumanSide(config: GameConfig | undefined, color: Color): boolean {
  return config?.opponent === OpponentType.Human ||
    (config?.opponent === OpponentType.Computer && config.myColor === color);
}
