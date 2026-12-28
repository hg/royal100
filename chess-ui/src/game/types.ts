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

// Search time per move in seconds; the same on every device. The setup
// slider moves through human-friendly stops rather than millisecond-level
// values; Advanced settings still accepts arbitrary or longer times.
// The 20s cap lets a device ~17x slower than a fast desktop (0.2M vs 3.2M
// nodes/s in Chromium) reach the depth a fast device hits at the 1s default.
export const moveTimeOptions = [
  0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.75,
  1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15, 20,
] as const;

export const moveTimeRange = {
  min: moveTimeOptions[0],
  max: moveTimeOptions[moveTimeOptions.length - 1],
  default: 1,
} as const;

export const moveTimeSliderSteps = moveTimeOptions.length - 1;

export function moveTimeToSlider(seconds: number): number {
  const { min, max } = moveTimeRange;
  const clamped = Math.min(max, Math.max(min, seconds));
  let nearest = 0;
  for (let index = 1; index < moveTimeOptions.length; index++) {
    if (Math.abs(Math.log(moveTimeOptions[index] / clamped)) <
        Math.abs(Math.log(moveTimeOptions[nearest] / clamped))) {
      nearest = index;
    }
  }
  return nearest;
}

export function sliderToMoveTime(position: number): number {
  const index = Math.min(moveTimeOptions.length - 1, Math.max(0, Math.round(position)));
  return moveTimeOptions[index];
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
