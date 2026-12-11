import { opposite } from "chessgroundx/util.js";
import type { Color } from "chessgroundx/types";
import { parseFen } from "../utils/chess.ts";
import { pieces } from "../utils/consts.ts";
import { DrawReason, OpponentType, StateType, UndoMove, WinReason } from "./types.ts";
import type { GameConfig, GameState, Move } from "./types.ts";

export type SerializedClocks = {
  [key in Color]: {
    total: number;
    remaining: number;
  };
};

export interface SerializedState {
  version: number;
  state: GameState;
  moves: Move[];
  undo: UndoMove;
  clocks: SerializedClocks;
  config: GameConfig;
}

export function parseState(json: string): SerializedState | undefined {
  try {
    const state: unknown = JSON.parse(json);
    if (isRecord(state) && isRecord(state.config) && state.config.opponent === "ComputerVsComputer") {
      state.config.opponent = OpponentType.Auto;
    }
    return isSave(state) ? state : undefined;
  } catch {
    return undefined;
  }
}

function isSave(value: unknown): value is SerializedState {
  if (!isRecord(value) || value.version !== 1 || !isResult(value.state) ||
      !isUndo(value.undo) || !Array.isArray(value.moves) || !value.moves.every(isMove) ||
      !isRecord(value.clocks) || !isClock(value.clocks.white) || !isClock(value.clocks.black)) {
    return false;
  }
  const config = value.config;
  return isRecord(config) &&
    Object.values(OpponentType).some((opponent) => opponent === config.opponent) &&
    isColor(config.myColor) && isTime(config.totalTime) && isTime(config.plyIncrement) &&
    (config.plyTime === undefined || isTime(config.plyTime)) &&
    isTime(config.depth) && isUndo(config.undo) && typeof config.showAnalysis === "boolean" &&
    (config.fen === undefined || config.fen === "" || isFen(config.fen));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isClock(value: unknown): boolean {
  return isRecord(value) && isTime(value.remaining) && isTime(value.total);
}

function isColor(value: unknown): value is Color {
  return value === "white" || value === "black";
}

function isUndo(value: unknown): boolean {
  return Object.values(UndoMove).some((mode) => mode === value);
}

function isResult(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  switch (value.state) {
    case StateType.Playing:
    case StateType.Paused:
      return true;
    case StateType.Win:
      return isColor(value.side) && Object.values(WinReason).some((reason) => reason === value.reason);
    case StateType.Draw:
      return Object.values(DrawReason).some((reason) => reason === value.reason);
    default:
      return false;
  }
}

function isFen(value: unknown): value is string {
  return typeof value === "string" && /^\S+\s+[wb]\s+\S+\s+\S+\s+\S+\s+\d+\s+\d+\s*$/.test(value);
}

function isPiece(value: unknown): boolean {
  return isRecord(value) && isColor(value.color) &&
    typeof value.role === "string" && /^[a-z]+-piece$/.test(value.role) &&
    (value.promoted === undefined || typeof value.promoted === "boolean");
}

function isMove(value: unknown): boolean {
  const isKey = (key: unknown) => typeof key === "string" && /^[a-j][1-9:]$/.test(key);
  return isRecord(value) && isColor(value.color) && isKey(value.from) && isKey(value.to) &&
    isPiece(value.piece) && isFen(value.fen) && typeof value.check === "boolean" &&
    typeof value.mate === "boolean" && (value.captured === undefined || isPiece(value.captured)) &&
    (value.coronationPosition === undefined || typeof value.coronationPosition === "string");
}

export function recoverCoronationTimeout(
  save: SerializedState
): SerializedState | undefined {
  const { state, config, clocks, moves } = save;
  if (
    config.opponent !== OpponentType.Computer ||
    state.state !== StateType.Win ||
    state.reason !== WinReason.Timeout ||
    state.side !== config.myColor
  ) {
    return;
  }

  const human = config.myColor;
  const computer = opposite(human);
  if (clocks[computer].remaining !== 0 || clocks[human].remaining <= 0) {
    return;
  }

  const rejectedMove = moves.findIndex((move, index) => {
    const capture = moves[index - 1];
    return (
      capture?.color === human &&
      capture.captured?.color === computer &&
      capture.captured.role === pieces.queen &&
      move.color === human &&
      move.fen === capture.fen
    );
  });
  if (rejectedMove === -1) {
    return;
  }

  const fen = moves[rejectedMove].fen;
  const position = parseFen(fen);
  if (position.color !== computer || !position.princess[computer]) {
    return;
  }

  // The old UI could record failed attempts and then one reply before timing out.
  const lastMove = moves[moves.length - 1];
  if (
    moves.slice(rejectedMove, -1).some((move) => move.fen !== fen) ||
    (lastMove.fen !== fen && lastMove.color !== computer)
  ) {
    return;
  }

  return {
    ...save,
    state: { state: StateType.Playing },
    moves: moves.slice(0, rejectedMove),
    clocks: {
      ...clocks,
      [computer]: { ...clocks[computer], remaining: clocks[human].remaining },
    },
  };
}
