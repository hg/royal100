import assert from "node:assert/strict";
import type { Color, Key, Piece } from "chessgroundx/types";
import { defaultConfig, OpponentType, StateType, UndoMove } from "../src/game/game.ts";
import type { GameConfig, Move } from "../src/game/game.ts";
import type { GameEngine, ValidMoves } from "../src/game/engine.ts";
import type { SerializedState } from "../src/game/state.ts";
import { parseFen } from "../src/utils/chess.ts";
import type { BestMove, Score } from "../src/utils/chess.ts";

export const human = {
  ...defaultConfig,
  opponent: OpponentType.Human,
  totalTime: 0,
  plyIncrement: 0,
  undo: UndoMove.Full,
};

export const pawn: Piece = { color: "white", role: "p-piece" };
export const queen: Piece = { color: "black", role: "q-piece" };

export function fen(
  squares: Partial<Record<Key, string>>,
  side: Color = "white",
  fields = "- - - 0 1"
) {
  const ranks: string[] = [];
  for (const rank of ":987654321") {
    ranks.push([...("abcdefghij")].map((file) => squares[`${file}${rank}` as Key] ?? "1").join(""));
  }
  return `${ranks.join("/")} ${side[0]} ${fields}`;
}

export function save(fen: string, overrides: Partial<GameConfig> = {}, moves: Move[] = []): SerializedState {
  const config = { ...human, fen, ...overrides };
  return {
    version: 1,
    config,
    undo: config.undo,
    state: { state: StateType.Playing },
    clocks: {
      white: { remaining: config.totalTime * 1000, total: config.totalTime * 1000 },
      black: { remaining: config.totalTime * 1000, total: config.totalTime * 1000 },
    },
    moves,
  };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { resolve, reject, promise };
}

export class ScriptedEngine implements GameEngine {
  readonly fenRequests: string[] = [];
  readonly legalRequests: string[] = [];
  readonly checkerRequests: string[] = [];
  readonly searches: string[] = [];
  readonly options: Parameters<GameEngine["newGame"]>[0][] = [];
  readonly replies = new Map<string, string>();
  readonly legal = new Map<string, ValidMoves>();
  readonly checkersByPosition = new Map<string, Key[]>();
  readonly scores = new Set<(score: Score) => void>();
  search?: () => BestMove | undefined | Promise<BestMove | undefined>;
  startup?: Promise<void>;
  stops = 0;
  quits = 0;

  async newGame(options: Parameters<GameEngine["newGame"]>[0]) {
    this.options.push(options);
    await this.startup;
  }

  async fen(position: string) {
    this.fenRequests.push(position);
    const result = this.replies.get(position);
    assert(result || !position.includes(" moves "), `No scripted FEN for "${position}"`);
    return parseFen(result ?? position);
  }

  async validMoves(position: string) {
    this.legalRequests.push(position);
    return this.legal.get(position) ?? this.legal.get(this.replies.get(position) ?? position) ??
      { destinations: {}, promotions: {} };
  }

  async checkers(position: string) {
    this.checkerRequests.push(position);
    return this.checkersByPosition.get(position) ?? this.checkersByPosition.get(this.replies.get(position) ?? position) ?? [];
  }

  async calculateMove(position: string) {
    this.searches.push(position);
    assert(this.search, `Unexpected search: ${position}`);
    return this.search();
  }

  subscribeScore(listener: (score: Score) => void) {
    this.scores.add(listener);
    return () => {
      this.scores.delete(listener);
    };
  }

  emitScore(score: Score) {
    for (const listener of this.scores) {
      listener(score);
    }
  }

  stopThinking() {
    this.stops++;
  }

  quit() {
    this.quits++;
  }
}
