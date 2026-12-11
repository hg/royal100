import type { Color, FEN, Key, Letter, Piece, Pieces } from "chessgroundx/types";
import { read, writeBoard } from "chessgroundx/fen.js";
import { opposite } from "chessgroundx/util.js";
import { assert } from "../utils/assert.ts";
import { parseFen, restoreCastlingRooks, ScoreType } from "../utils/chess.ts";
import type { BestMove, Score } from "../utils/chess.ts";
import { boardDimensions, depth, drawHalfMoves, drawMinMoves, fens, pieces } from "../utils/consts.ts";
import { secToMs } from "../utils/time.ts";
import { Clock } from "./clock.ts";
import { fenToString, fixBoardFen } from "./engine.ts";
import type { Destinations, Fen, GameEngine, ValidMoves } from "./engine.ts";
import type { SerializedState } from "./state.ts";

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
  depth: depth.default,
  totalTime: 600,
  plyIncrement: 10,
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
}

export interface Clocks {
  used: boolean;
  white: Clock;
  black: Clock;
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
} as const;
export type DrawReason = (typeof DrawReason)[keyof typeof DrawReason];

interface GameOptions {
  createEngine: (clocks: Clocks) => GameEngine;
  choosePromotion: (color: Color, choices: string[], signal: AbortSignal) => Promise<Letter>;
  confirmPrincessPromotion: (signal: AbortSignal) => Promise<boolean>;
  now?: () => number;
}

export class Game {
  private readonly options: GameOptions;
  private config?: GameConfig;
  private readonly engine: GameEngine;
  private readonly unsubscribeScore: () => void;
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  private operation?: AbortController;
  private undidMove?: Color;
  private enginePosition = "";
  private validMoves?: ValidMoves;
  private score?: Score;
  private undo: UndoMove = UndoMove.Single;
  private history: Move[] = [];
  private position?: Fen;
  private result: GameState = { state: StateType.Paused };
  private selectedMove?: number;
  private checkedColor?: Color;
  private thinking = false;
  private suggestedMove?: BestMove;
  private choices?: { sources: Key[]; target: Key };
  readonly clocks: Clocks;

  constructor(options: GameOptions) {
    this.options = options;
    this.clocks = {
      used: false,
      white: new Clock(() => this.onTimeout("white"), options.now),
      black: new Clock(() => this.onTimeout("black"), options.now),
    };
    this.engine = options.createEngine(this.clocks);
    this.unsubscribeScore = this.engine.subscribeScore((score) => {
      // Auto plays both sides; display the score from White's perspective.
      this.score = this.isAuto && this.turnColor === "black"
        ? { ...score, value: -score.value }
        : score;
      this.notifyChange();
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyChange() {
    for (const listener of this.listeners) {
      listener();
    }
  }

  // The engine has one current position. Keep separate user actions from
  // interleaving requests, including while waiting for a promotion decision.
  private async run<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    if (this.disposed || this.operation) {
      return;
    }
    const operation = new AbortController();
    this.operation = operation;
    try {
      this.notifyChange();
      return await action(operation.signal);
    } catch (error) {
      if (!operation.signal.aborted) {
        throw error;
      }
    } finally {
      this.operation = undefined;
      this.thinking = false;
      this.notifyChange();
    }
  }

  get state(): GameState {
    return this.result;
  }

  get fen(): Fen | undefined {
    return this.position;
  }

  get moves(): readonly Move[] {
    return this.history;
  }

  get currentMove(): number | undefined {
    return this.selectedMove;
  }

  get check(): Color | undefined {
    return this.checkedColor;
  }

  get turnColor(): Color {
    return this.position?.color ?? "white";
  }

  get bottomColor(): Color {
    return this.config?.opponent === OpponentType.Computer
      ? this.config.myColor
      : "white";
  }

  get topColor(): Color {
    return opposite(this.bottomColor);
  }

  get isPlaying(): boolean {
    return this.result.state === StateType.Playing;
  }

  get isThinking(): boolean {
    return this.thinking;
  }

  get isReady(): boolean {
    return this.config !== undefined;
  }

  get isAuto(): boolean {
    return this.config?.opponent === OpponentType.Auto;
  }

  get isMyTurn(): boolean {
    return this.isPlaying && isHumanSide(this.config, this.turnColor);
  }

  get canMove(): boolean {
    return this.isMyTurn && !this.operation;
  }

  get destinations(): Destinations | undefined {
    return this.validMoves?.destinations;
  }

  get moveChoices() {
    return this.choices;
  }

  get hint(): BestMove | undefined {
    return this.suggestedMove;
  }

  get gameScore(): Score | undefined {
    return this.config?.showAnalysis ? this.score : undefined;
  }

  get hasWon(): boolean {
    return !this.isPlaying && (
      this.config?.opponent === OpponentType.Human ||
      (this.result.state === StateType.Win && isHumanSide(this.config, this.result.side))
    );
  }

  get canOfferDraw(): boolean {
    return this.isPlaying && !this.operation &&
      this.config?.opponent === OpponentType.Computer &&
      this.history.length >= drawMinMoves && this.score !== undefined;
  }

  get canUndoLastMove(): boolean {
    return this.canUndo(this.history.length - 2);
  }

  canUndo = (index: number): boolean => {
    const move = this.history[index];
    if (!move || this.operation) {
      return false;
    }
    if (!this.isPlaying) {
      return true;
    }
    if (!this.isMyTurn || this.undo === UndoMove.None || index < 2 || move.color !== this.turnColor) {
      return false;
    }
    return this.undo === UndoMove.Full ||
      (this.undidMove !== this.turnColor && index === this.history.length - 2);
  };

  undoLastMove = () => this.undoMove(this.history.length - 2);

  undoMove = async (index: number) => {
    if (!this.canUndo(index)) {
      return;
    }
    await this.run(async (signal) => {
      const playing = this.isPlaying;
      const move = this.history[playing ? index - 1 : index];
      const position = parseFen(move.fen);
      if (playing) {
        assert(this.config);
        const command = await this.restoreEnginePosition(this.config, this.history.slice(0, index), position, signal);
        const validMoves = await this.engine.validMoves(command);
        signal.throwIfAborted();
        this.history.splice(index);
        this.undidMove = position.color;
        this.enginePosition = command;
        this.validMoves = validMoves;
      }

      this.position = position;
      this.checkedColor = move.check ? position.color : undefined;
      this.selectedMove = playing ? undefined : index;
      this.clearChoices();
    });
  };

  private clearChoices() {
    this.choices = undefined;
    this.suggestedMove = undefined;
  }

  async chooseSquare(key: Key): Promise<"ignored" | "invalid" | "choose-source" | "moved"> {
    if (!this.canMove) {
      return "ignored";
    }
    if (this.choices) {
      const { sources, target } = this.choices;
      this.choices = undefined;
      if (sources.includes(key)) {
        return (await this.move(key, target)) ? "moved" : "ignored";
      }
      this.notifyChange();
      return "invalid";
    }
    const sources = Object.entries(this.destinations ?? {})
      .filter(([, targets]) => targets.includes(key))
      .map(([source]) => source as Key);
    if (!sources.length) {
      return "invalid";
    }
    if (sources.length === 1) {
      return (await this.move(sources[0], key)) ? "moved" : "ignored";
    }
    this.clearChoices();
    this.choices = { sources, target: key };
    this.notifyChange();
    return "choose-source";
  }

  async move(from: Key, to: Key): Promise<boolean> {
    if (!this.canMove || !this.destinations?.[from]?.includes(to)) {
      return false;
    }
    let applied = false;
    await this.run(async (signal) => {
      applied = await this.applyMove({ from, to }, signal);
      if (applied) {
        await this.playComputerTurns(signal);
      }
    });
    return applied;
  }

  private async applyMove(move: BestMove, signal: AbortSignal): Promise<boolean> {
    const before = this.position;
    const config = this.config;
    assert(before && config);
    const { pieces: board } = read(before.pieces, boardDimensions);
    const { from, to } = move;
    const moving = board.get(from);
    if (!moving || moving.color !== before.color) {
      this.finish({ state: StateType.Paused });
      return false;
    }
    const captured = capturedPiece(before, board, moving, from, to);
    const choices = this.validMoves?.promotions[from + to];
    const promotion = this.isMyTurn && choices?.length
      ? await this.options.choosePromotion(moving.color, choices, signal)
      : move.promotion;
    signal.throwIfAborted();

    const token = `${move.coronation || ""}${from}${to}${promotion || ""}`;
    const command = appendMove(this.enginePosition, token);
    const played = await this.engine.fen(command);
    signal.throwIfAborted();
    if (played.color === before.color) {
      this.finish({ state: StateType.Paused });
      return false;
    }

    const { pieces: nextBoard } = read(played.pieces, boardDimensions);
    const next = isHumanSide(config, played.color) && captured
      ? await this.applyRoyaltyCapture(played, nextBoard, captured, signal)
      : played;
    signal.throwIfAborted();

    const pendingCoronation = hasPendingCoronation(config, next, captured);
    const coronationReply = hasPendingCoronation(config, before, this.history.at(-1)?.captured);
    let nextCommand = command;
    if (next !== played || (!pendingCoronation && exposesCoronation(captured, nextBoard, next.color))) {
      // Use the board directly if replay would reopen an unavailable coronation.
      nextCommand = next.to;
    } else if (coronationReply) {
      // The engine's repetition key doesn't distinguish a pending coronation.
      // Retain the capture context only if the reply starts another coronation.
      if (!pendingCoronation) {
        nextCommand = next.to;
      }
    } else if (before.halfMoves === 0 || next.halfMoves === 0) {
      // Trim at a pawn move or capture while retaining the latest move.
      nextCommand = appendMove(before.to, token);
    }

    const checkers = await this.engine.checkers(nextCommand);
    signal.throwIfAborted();
    const checker = checkers.map((key) => nextBoard.get(key)).find((piece) => piece !== undefined);
    const check = checker ? opposite(checker.color) : undefined;
    const validMoves = await this.engine.validMoves(nextCommand);
    signal.throwIfAborted();
    const result = this.getEndgame(next, validMoves);

    const clock = this.clocks[moving.color];
    const wasRunning = clock.isActive;
    clock.stop();
    if (wasRunning && clock.remainingMs === 0) {
      this.onTimeout(moving.color);
      return false;
    }
    const mate = result?.state === StateType.Win && result.reason === WinReason.Mate;
    this.history.push({
      from, to, captured, check: Boolean(check), mate,
      piece: moving.role === pieces.king ? moving : (nextBoard.get(to) ?? moving),
      color: before.color, fen: next.to,
      coronationPosition: pendingCoronation ? nextCommand : undefined,
    });
    this.position = next;
    this.validMoves = validMoves;
    this.enginePosition = nextCommand;
    this.checkedColor = check;
    this.selectedMove = undefined;
    this.clearChoices();
    if (this.undidMove === moving.color) {
      this.undidMove = undefined;
    }
    if (this.clocks.used) {
      clock.add(secToMs(config.plyIncrement));
    }
    if (result) {
      this.finish(result);
    } else {
      if (this.clocks.used) {
        this.clocks[next.color].continue();
      }
      this.notifyChange();
    }
    return true;
  }

  private async applyRoyaltyCapture(
    position: Fen,
    board: Pieces,
    captured: Piece,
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
      if (princess && await this.options.confirmPrincessPromotion(signal)) {
        signal.throwIfAborted();
        board.set(princess[0], { color, role: pieces.queen, promoted: true });
        next.pieces = fixBoardFen(writeBoard(board, boardDimensions));
      }
    }
    next.to = fenToString(next);
    return next;
  }

  private getEndgame(fen: Fen, validMoves: ValidMoves): GameState | undefined {
    if (fen.halfMoves >= drawHalfMoves) {
      return { state: StateType.Draw, reason: DrawReason.HalfMoves };
    }
    if (hasMoves(validMoves)) {
      return;
    }
    if (validMoves.mate) {
      return { state: StateType.Win, side: opposite(fen.color), reason: WinReason.Mate };
    }
    return { state: StateType.Draw, reason: DrawReason.Stalemate };
  }

  private finish(state: GameState) {
    this.result = state;
    this.clocks.white.stop();
    this.clocks.black.stop();
    this.selectedMove = this.history.length ? this.history.length - 1 : undefined;
    this.clearChoices();
    this.notifyChange();
  }

  private onTimeout(loser: Color) {
    if (this.clocks.used && this.isPlaying) {
      this.endPlay({ state: StateType.Win, side: opposite(loser), reason: WinReason.Timeout });
    }
  }

  private endPlay(state: GameState) {
    this.operation?.abort();
    this.stopThinking();
    this.finish(state);
  }

  resign = () => {
    if (this.isPlaying && this.config && !this.isAuto) {
      const loser = this.config.opponent === OpponentType.Human ? this.turnColor : this.config.myColor;
      this.endPlay({ state: StateType.Win, side: opposite(loser), reason: WinReason.Resign });
    }
  };

  stopThinking = () => {
    if (this.thinking) {
      this.engine.stopThinking();
    }
  };

  private async calculateMove(signal: AbortSignal) {
    this.thinking = true;
    this.notifyChange();
    try {
      signal.throwIfAborted();
      const move = await this.engine.calculateMove(this.enginePosition);
      signal.throwIfAborted();
      return move;
    } finally {
      this.thinking = false;
    }
  }

  private async restoreEnginePosition(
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
      const replayed = await this.engine.fen(last.coronationPosition);
      signal.throwIfAborted();
      if (replayed.to === position.to) {
        return last.coronationPosition;
      }
    }
    // The engine checks repetition only since the last pawn move or capture.
    // With a zero clock, still replay the latest move for its capture context.
    const start = Math.max(0, history.length - Math.max(1, position.halfMoves));
    for (const index of start === lastIndex ? [start] : [start, lastIndex]) {
      const previous = history[index - 1];
      // Start after the reply so the position with a pending coronation
      // cannot count toward repetition after the coronation is resolved.
      const coronationReply = !pendingCoronation && previous &&
        hasPendingCoronation(config, parseFen(previous.fen), previous.captured);
      const replayStart = coronationReply ? index + 1 : index;
      if (replayStart > lastIndex) {
        return position.to;
      }
      const command = replayMoves(history, config.fen || fens.start, replayStart, pendingCoronation);
      if (!command) {
        break;
      }
      // Older saves and UI-applied coronations can differ from engine replay.
      const replayed = await this.engine.fen(command);
      signal.throwIfAborted();
      if (replayed.to === position.to) {
        return command;
      }
    }
    return position.to;
  }

  async getHint(): Promise<BestMove | undefined> {
    if (!this.canMove || !this.position) {
      return;
    }
    return this.run(async (signal) => {
      this.clearChoices();
      this.suggestedMove = await this.calculateMove(signal);
      return this.suggestedMove;
    });
  }

  async offerDraw(): Promise<boolean> {
    if (!this.canOfferDraw || !this.position) {
      return false;
    }
    return (await this.run(async (signal) => {
      await this.calculateMove(signal);
      if (this.score?.type !== ScoreType.Chances || this.score.value >= 20) {
        return false;
      }
      this.finish({ state: StateType.Draw, reason: DrawReason.Agreement });
      return true;
    })) ?? false;
  }

  private async playComputerTurns(signal: AbortSignal) {
    while (!signal.aborted && this.isPlaying && !this.isMyTurn && this.position) {
      const move = await this.calculateMove(signal);
      if (!move) {
        this.finish({ state: StateType.Paused });
        return;
      }
      if (!(await this.applyMove(move, signal))) {
        return;
      }
    }
  }

  async newGame(config: GameConfig) {
    assert(!this.isPlaying);
    await this.run((signal) => this.start(config, signal));
  }

  async restoreGame(save: SerializedState) {
    assert(!this.isPlaying);
    if (save.version !== 1) {
      throw new Error("invalid state version " + save.version);
    }
    await this.run((signal) => this.start(save.config, signal, save));
  }

  private async start(config: GameConfig, signal: AbortSignal, save?: SerializedState) {
    await this.engine.newGame({
      depth: config.depth > depth.max ? undefined : config.depth,
      moveTime: config.plyTime,
      increment: config.plyIncrement,
    });
    signal.throwIfAborted();

    const startFen = config.fen || fens.start;
    const history = save?.moves.map((move) => {
      const fen = restoreCastlingRooks(move.fen, startFen);
      const coronationPosition = move.coronationPosition && restoreCastlingRooks(move.coronationPosition, startFen);
      return fen === move.fen && coronationPosition === move.coronationPosition
        ? move
        : { ...move, fen, coronationPosition };
    }) ?? [];
    const last = history.at(-1);
    const position = await this.engine.fen(last?.fen ?? startFen);
    signal.throwIfAborted();

    let state = save?.state ?? { state: StateType.Playing };
    let command = position.to;
    let validMoves: ValidMoves | undefined;
    if (state.state === StateType.Playing) {
      command = await this.restoreEnginePosition(config, history, position, signal);
      validMoves = await this.engine.validMoves(command);
      signal.throwIfAborted();
      if (config.opponent === OpponentType.Auto) {
        state = this.getEndgame(position, validMoves) ?? state;
      }
    } else if (state.state === StateType.Draw && state.reason === DrawReason.Stalemate && last) {
      // Older versions could save a mate without check as a stalemate.
      command = await this.restoreEnginePosition(config, history, position, signal);
      const finalMoves = await this.engine.validMoves(command);
      signal.throwIfAborted();
      if (finalMoves.mate) {
        state = { state: StateType.Win, side: opposite(position.color), reason: WinReason.Mate };
        history[history.length - 1] = { ...last, mate: true };
      }
    }

    this.config = { ...config };
    this.undo = save?.undo ?? config.undo;
    this.history = history;
    this.selectedMove = last ? this.history.length - 1 : undefined;
    this.position = position;
    this.validMoves = validMoves;
    this.enginePosition = command;
    this.checkedColor = last?.check ? position.color : undefined;
    this.undidMove = undefined;
    this.score = undefined;
    this.clearChoices();
    this.clocks.used = config.totalTime > 0;
    for (const color of ["white", "black"] as const) {
      const clock = this.clocks[color];
      const savedClock = save?.clocks[color];
      clock.stop();
      clock.set(savedClock?.remaining ?? secToMs(config.totalTime), savedClock?.total);
    }
    this.result = { ...state };
    this.notifyChange();
    if ((save || this.isAuto) && this.isPlaying && this.clocks.used) {
      this.clocks[position.color].continue();
    }
    await this.playComputerTurns(signal);
  }

  serialize(): SerializedState {
    assert(this.config);
    return {
      version: 1,
      state: { ...this.result },
      undo: this.undo,
      clocks: {
        white: { remaining: this.clocks.white.remainingMs, total: this.clocks.white.totalMs },
        black: { remaining: this.clocks.black.remainingMs, total: this.clocks.black.totalMs },
      },
      config: { ...this.config },
      moves: [...this.history],
    };
  }

  stop() {
    this.operation?.abort();
    this.engine.quit();
    this.finish({ state: StateType.Paused });
  }

  dispose() {
    if (!this.disposed) {
      this.disposed = true;
      this.listeners.clear();
      this.unsubscribeScore();
      this.stop();
    }
  }
}

function isHumanSide(config: GameConfig | undefined, color: Color): boolean {
  return config?.opponent === OpponentType.Human ||
    (config?.opponent === OpponentType.Computer && config.myColor === color);
}

function hasPendingCoronation(config: GameConfig, position: Fen, captured?: Piece): boolean {
  return captured?.role === pieces.queen && position.princess[position.color] &&
    !isHumanSide(config, position.color);
}

function exposesCoronation(captured: Piece | undefined, board: Pieces, color: Color): boolean {
  return captured?.role === pieces.queen &&
    Array.from(board.values()).some((piece) => piece.color === color && piece.role === pieces.princess);
}

function hasMoves(moves: ValidMoves): boolean {
  return Object.values(moves.destinations).some((targets) => targets.length > 0);
}

function recordedMoveToken(move: Move, board: Pieces): string {
  const promoted = board.get(move.from)?.role === pieces.pawn && move.piece.role !== pieces.pawn;
  return `${move.from}${move.to}${promoted ? move.piece.role[0] : ""}`;
}

function appendMove(command: string, token: string): string {
  return command.includes(" moves ") ? `${command} ${token}` : `${command} moves ${token}`;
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
  let { pieces: beforeBoard } = read(before.pieces, boardDimensions);

  let command = before.to;
  let coronation = "";
  if (previous?.captured?.role === pieces.queen && before.princess[first.color]) {
    const beforeCapture = parseFen(history[start - 2]?.fen ?? startFen);
    const { pieces: beforeCaptureBoard } = read(beforeCapture.pieces, boardDimensions);
    command = previous.coronationPosition ??
      appendMove(beforeCapture.to, recordedMoveToken(previous, beforeCaptureBoard));
    const { pieces: afterFirst } = read(parseFen(first.fen).pieces, boardDimensions);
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
    const { pieces: board } = read(after.pieces, boardDimensions);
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

function capturedPiece(
  fen: Fen,
  board: Pieces,
  moving: Piece,
  from: Key,
  to: Key
): Piece | undefined {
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
