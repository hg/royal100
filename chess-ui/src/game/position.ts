import { read, writeBoard } from "chessgroundx/fen.js";
import type { Color, Key, Letter, Piece, Pieces } from "chessgroundx/types";
import { opposite } from "chessgroundx/util.js";
import { fenToString, fixBoardFen, parseFen, restoreCastlingRooks } from "../utils/chess.ts";
import { boardDimensions, drawHalfMoves, fens, pieces } from "../utils/consts.ts";
import type { BestMove, Fen, GameEngine, ValidMoves } from "./engineTypes.ts";
import { appendMove, exposesCoronation, hasPendingCoronation, restoreEnginePosition } from "./replay.ts";
import type { SerializedState } from "./state.ts";
import { DrawReason, isHumanSide, OpponentType, StateType, WinReason } from "./types.ts";
import type { GameConfig, GameState, Move } from "./types.ts";

export interface PositionView {
  fen: Fen;
  check?: Color;
}

export interface Position extends PositionView {
  command: string;
  validMoves?: ValidMoves;
}

export interface PromotionDecisions {
  choosePromotion: (color: Color, choices: string[], signal: AbortSignal) => Promise<Letter>;
  confirmPrincessPromotion: (signal: AbortSignal) => Promise<boolean>;
}

interface MoveContext {
  position: Position;
  config: GameConfig;
  lastMove?: Move;
}

interface PreparedMove {
  position: Position;
  record: Move;
  result?: GameState;
}

// Resolve the engine's reply and player choices before the game commits any state.
export async function prepareMove(
  engine: Pick<GameEngine, "fen" | "checkers" | "validMoves">,
  { position, config, lastMove }: MoveContext,
  move: BestMove,
  decisions: PromotionDecisions,
  signal: AbortSignal
): Promise<PreparedMove | undefined> {
  const before = position.fen;
  const board = read(before.pieces, boardDimensions).pieces;
  const { from, to } = move;
  const moving = board.get(from);
  if (!moving || moving.color !== before.color) {
    return;
  }

  const captured = capturedPiece(before, board, moving, from, to);
  const choices = position.validMoves?.promotions[from + to];
  const promotion = !move.promotion && isHumanSide(config, moving.color) && choices?.length
    ? await decisions.choosePromotion(moving.color, choices, signal)
    : move.promotion;
  signal.throwIfAborted();

  const token = `${move.coronation || ""}${from}${to}${promotion || ""}`;
  const command = appendMove(position.command, token);
  const played = await engine.fen(command);
  signal.throwIfAborted();
  if (played.color === before.color) {
    return;
  }

  const nextBoard = read(played.pieces, boardDimensions).pieces;
  const next = captured && isHumanSide(config, played.color)
    ? await resolveRoyalCapture(played, nextBoard, captured, decisions, signal)
    : played;
  signal.throwIfAborted();

  const pendingCoronation = hasPendingCoronation(config, next, captured);
  const coronationReply = hasPendingCoronation(config, before, lastMove?.captured);
  let nextCommand = command;
  if (next !== played || (!pendingCoronation && exposesCoronation(captured, nextBoard, next.color))) {
    // Use the board directly if replay would reopen an unavailable coronation.
    nextCommand = next.to;
  } else if (coronationReply) {
    // The engine's repetition key ignores pending coronation. Keep the capture
    // context only if the reply starts another coronation.
    if (!pendingCoronation) {
      nextCommand = next.to;
    }
  } else if (before.halfMoves === 0 || next.halfMoves === 0) {
    // Trim the repetition window while retaining the latest move.
    nextCommand = appendMove(before.to, token);
  }

  const checkers = await engine.checkers(nextCommand);
  signal.throwIfAborted();
  const checker = checkers.map((key) => nextBoard.get(key)).find((piece) => piece !== undefined);
  const check = checker ? opposite(checker.color) : undefined;
  const validMoves = await engine.validMoves(nextCommand);
  signal.throwIfAborted();
  const result = getEndgame(next, validMoves);
  return {
    position: { fen: next, command: nextCommand, check, validMoves },
    record: {
      from,
      to,
      captured,
      check: Boolean(check),
      mate: result?.state === StateType.Win && result.reason === WinReason.Mate,
      piece: moving.role === pieces.king ? moving : (nextBoard.get(to) ?? moving),
      color: moving.color,
      fen: next.to,
      coronationPosition: pendingCoronation ? nextCommand : undefined,
    },
    result,
  };
}

export function recordedPosition(move: Move, fen = parseFen(move.fen)): PositionView {
  return { fen, check: move.check ? fen.color : undefined };
}

export async function inspectPosition(
  engine: Pick<GameEngine, "fen" | "validMoves">,
  config: GameConfig,
  history: readonly Move[],
  view: PositionView,
  signal: AbortSignal
): Promise<Position & { validMoves: ValidMoves }> {
  const command = await restoreEnginePosition(engine, config, history, view.fen, signal);
  signal.throwIfAborted();
  const validMoves = await engine.validMoves(command);
  signal.throwIfAborted();
  return { ...view, command, validMoves };
}

export async function loadGamePosition(
  engine: Pick<GameEngine, "fen" | "validMoves">,
  config: GameConfig,
  save: Pick<SerializedState, "moves" | "state"> | undefined,
  signal: AbortSignal
): Promise<{ history: Move[]; position: Position; state: GameState }> {
  const startFen = config.fen || fens.start;
  const history = save?.moves.map((move) => {
    const fen = restoreCastlingRooks(move.fen, startFen);
    const coronationPosition = move.coronationPosition && restoreCastlingRooks(move.coronationPosition, startFen);
    return fen === move.fen && coronationPosition === move.coronationPosition
      ? move
      : { ...move, fen, coronationPosition };
  }) ?? [];
  const last = history.at(-1);
  const fen = await engine.fen(last?.fen ?? startFen);
  signal.throwIfAborted();

  const view = last ? recordedPosition(last, fen) : { fen };
  let state = save?.state ?? { state: StateType.Playing };
  if (state.state === StateType.Playing) {
    const position = await inspectPosition(engine, config, history, view, signal);
    if (config.opponent === OpponentType.Auto || position.validMoves.insufficientMaterial) {
      state = getEndgame(fen, position.validMoves) ?? state;
    }
    return { history, position, state };
  }

  // Older versions could save a mate without check as a stalemate.
  if (state.state === StateType.Draw && state.reason === DrawReason.Stalemate && last) {
    const position = await inspectPosition(engine, config, history, view, signal);
    if (position.validMoves.mate) {
      state = { state: StateType.Win, side: opposite(fen.color), reason: WinReason.Mate };
      history[history.length - 1] = { ...last, mate: true };
    }
  }
  return { history, position: { ...view, command: fen.to }, state };
}

function getEndgame(fen: Fen, validMoves: ValidMoves): GameState | undefined {
  if (validMoves.insufficientMaterial) {
    return { state: StateType.Draw, reason: DrawReason.InsufficientMaterial };
  }
  if (fen.halfMoves >= drawHalfMoves) {
    return { state: StateType.Draw, reason: DrawReason.HalfMoves };
  }
  if (Object.values(validMoves.destinations).some((targets) => targets.length > 0)) {
    return;
  }
  if (validMoves.mate) {
    return { state: StateType.Win, side: opposite(fen.color), reason: WinReason.Mate };
  }
  return { state: StateType.Draw, reason: DrawReason.Stalemate };
}

async function resolveRoyalCapture(
  position: Fen,
  board: Pieces,
  captured: Piece,
  decisions: PromotionDecisions,
  signal: AbortSignal
): Promise<Fen> {
  const { color, role } = captured;
  if (role !== pieces.princess && (role !== pieces.queen || !position.princess[color])) {
    return position;
  }
  const next = { ...position, princess: { ...position.princess, [color]: false } };
  if (role === pieces.queen) {
    const princess = Array.from(board).find(([, piece]) =>
      piece.color === color && piece.role === pieces.princess
    );
    if (princess && await decisions.confirmPrincessPromotion(signal)) {
      signal.throwIfAborted();
      board.set(princess[0], { color, role: pieces.queen, promoted: true });
      next.pieces = fixBoardFen(writeBoard(board, boardDimensions));
    }
  }
  next.to = fenToString(next);
  return next;
}

function capturedPiece(fen: Fen, board: Pieces, moving: Piece, from: Key, to: Key): Piece | undefined {
  const target = board.get(to);
  if (target && target.color !== moving.color) {
    return target;
  }
  const passed = fen.enPassant;
  if (!passed || target || moving.role !== pieces.pawn || from[0] === to[0] || to[0] !== passed.to[0]) {
    return;
  }
  // The engine records the pawn's entire advance; it may have crossed two squares.
  const rank = (square: Key) => square[1] === ":" ? 10 : Number(square[1]);
  const first = rank(passed.from);
  const last = rank(passed.to);
  const destination = rank(to);
  const pawn = board.get(passed.to);
  if (destination > Math.min(first, last) && destination < Math.max(first, last) &&
      pawn?.role === pieces.pawn && pawn.color !== moving.color) {
    return pawn;
  }
}
