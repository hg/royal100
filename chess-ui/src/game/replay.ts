import { read } from "chessgroundx/fen.js";
import type { Color, Piece, Pieces } from "chessgroundx/types";
import { parseFen } from "../utils/chess.ts";
import { boardDimensions, fens, pieces } from "../utils/consts.ts";
import type { Fen, GameEngine } from "./engineTypes.ts";
import { isHumanSide } from "./types.ts";
import type { GameConfig, Move } from "./types.ts";

export function hasPendingCoronation(config: GameConfig, fen: Fen, captured?: Piece): boolean {
  return captured?.role === pieces.queen && captured.color === fen.color && fen.princess[fen.color] &&
    fen.pieces.includes(fen.color==="white"?"S":"s") &&
    !isHumanSide(config, fen.color);
}

export function exposesCoronation(captured: Piece | undefined, board: Pieces, color: Color): boolean {
  return captured?.role === pieces.queen &&
    Array.from(board.values()).some((piece) => piece.color === color && piece.role === pieces.princess);
}

export function appendMove(command: string, token: string): string {
  return command.includes(" moves ") ? `${command} ${token}` : `${command} moves ${token}`;
}

export async function restoreEnginePosition(
  engine: Pick<GameEngine, "fen">,
  config: GameConfig,
  history: readonly Move[],
  position: Fen,
  signal: AbortSignal
): Promise<string> {
  const lastIndex = history.length - 1;
  const last = history[lastIndex];
  if (!last) {
    return position.to;
  }

  const pendingCoronation = hasPendingCoronation(config, position, last.captured);
  if (pendingCoronation && last.coronationPosition) {
    const replayed = await engine.fen(last.coronationPosition);
    signal.throwIfAborted();
    if (replayed.to === position.to) {
      return last.coronationPosition;
    }
  }

  // Rebuild the repetition window, then try the latest move alone to recover its capture context.
  const start = Math.max(0, history.length - Math.max(1, position.halfMoves));
  for (const index of start === lastIndex ? [start] : [start, lastIndex]) {
    const previous = history[index - 1];
    // A position with a pending coronation must not count toward repetition after the reply.
    const coronationReply = !pendingCoronation && previous &&
      hasPendingCoronation(config, parseFen(previous.fen), previous.captured);
    const replayStart = coronationReply ? index + 1 : index;
    if (replayStart > lastIndex) {
      break;
    }
    const command = replayMoves(history, config.fen || fens.start, replayStart, pendingCoronation);
    if (!command) {
      break;
    }
    // Older saves and UI-applied coronations can differ from engine replay.
    const replayed = await engine.fen(command);
    signal.throwIfAborted();
    if (replayed.to === position.to) {
      return command;
    }
  }
  return position.to;
}

function recordedMoveToken(move: Move, board: Pieces): string {
  const promoted = board.get(move.from)?.role === pieces.pawn && move.piece.role !== pieces.pawn;
  return `${move.from}${move.to}${promoted ? move.piece.role[0] : ""}`;
}

function replayMoves(
  history: readonly Move[],
  startFen: string,
  start: number,
  pendingCoronation: boolean
): string | undefined {
  const previous = history[start - 1];
  const first = history[start];
  const before = parseFen(previous?.fen ?? startFen);
  let beforeBoard = read(before.pieces, boardDimensions).pieces;

  let command = before.to;
  let coronation = "";
  if (previous?.captured?.role === pieces.queen && before.princess[first.color]) {
    const beforeCapture = parseFen(history[start - 2]?.fen ?? startFen);
    const beforeCaptureBoard = read(beforeCapture.pieces, boardDimensions).pieces;
    command = previous.coronationPosition ??
      appendMove(beforeCapture.to, recordedMoveToken(previous, beforeCaptureBoard));
    const afterFirst = read(parseFen(first.fen).pieces, boardDimensions).pieces;
    for (const [square, piece] of beforeBoard) {
      if (piece.color === first.color && piece.role === pieces.princess &&
          afterFirst.get(square === first.from ? first.to : square)?.role === pieces.queen) {
        coronation = "Q";
        break;
      }
    }
  }

  const lastIndex = history.length - 1;
  for (let index = start; index <= lastIndex; index++) {
    const move = history[index];
    const after = parseFen(move.fen);
    const board = read(after.pieces, boardDimensions).pieces;
    // A replay must not reopen a coronation already resolved by the human UI.
    if (index === lastIndex && !pendingCoronation && exposesCoronation(beforeBoard.get(move.to), board, after.color)) {
      return;
    }
    command = appendMove(command, `${coronation}${recordedMoveToken(move, beforeBoard)}`);
    coronation = "";
    beforeBoard = board;
  }
  return command;
}
