import { opposite } from "chessgroundx/util";
import type { Color } from "chessgroundx/types";
import { parseFen } from "../utils/chess";
import { pieces } from "../utils/consts";
import { OpponentType, StateType, WinReason } from "./game";
import type { GameConfig, GameState, Move, UndoMove } from "./game";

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
    const state: SerializedState = JSON.parse(json);
    if (state.version !== 1) {
      console.error("unsupported version", state.version);
      return undefined;
    }
    return state;
  } catch (e) {
    console.error("state parse failed", e);
    return undefined;
  }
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
