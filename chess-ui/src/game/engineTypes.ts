import type { Color, Key, Letter } from "chessgroundx/types";

export interface Promotions {
  [fromTo: string]: string[];
}

export interface Destinations {
  [key: string]: Key[];
}

export interface ValidMoves {
  destinations: Destinations;
  promotions: Promotions;
  mate?: true;
}

export interface Fen {
  to: string;
  pieces: string;
  color: Color;
  castling: string;
  princess: Record<Color, boolean>;
  enPassant?: {
    from: Key;
    to: Key;
  };
  halfMoves: number;
  fullMoves: number;
}

export interface BestMove {
  from: Key;
  to: Key;
  promotion?: Letter;
  coronation?: "K" | "Q";
}

export interface BestChoice {
  choice: "accept" | "decline";
  reply?: BestMove;
}

export const ScoreType = {
  Chances: "chances",
  Mate: "mate",
} as const;
export type ScoreType = (typeof ScoreType)[keyof typeof ScoreType];

export interface Score {
  type: ScoreType;
  value: number;
}

export interface EngineOptions {
  depth?: number;
  moveTime?: number;
  increment?: number;
}

export interface GameEngine {
  newGame(options: EngineOptions): Promise<void>;
  calculateMove(position: string): Promise<BestMove | undefined>;
  checkers(position: string): Promise<Key[]>;
  fen(position: string): Promise<Fen>;
  validMoves(position: string): Promise<ValidMoves>;
  subscribeScore(listener: (score: Score) => void): () => void;
  stopThinking(): void;
  quit(): void;
}
