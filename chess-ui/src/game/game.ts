import { Api } from "chessgroundx/api";
import { Color, FEN, Key, Letter, Piece, Role } from "chessgroundx/types";
import { Chessground } from "chessgroundx";
import { read } from "chessgroundx/fen";
import { Clock } from "./clock";
import { choosePromotion, confirmPrincessPromotion } from "./gameUi";
import { assert } from "../utils/assert";
import { opposite } from "chessgroundx/util";
import { BestMove, parseFen, Score, ScoreType } from "../utils/chess";
import { numCpus } from "../utils/system";
import { isEmpty } from "../utils/util";
import {
  Engine,
  EngineEvent,
  Fen,
  fenToString,
  fixBoardFen,
  ValidMoves,
} from "./engine";
import {
  depth,
  dimension,
  drawHalfMoves,
  drawMinMoves,
  fens,
  pieces,
} from "../utils/consts";
import { playMoveSound, playSelectSound } from "./sounds";
import { secToMs } from "../utils/time";
import type { SerializedState } from "./state";
import { cloneAddressRows } from "./address";

export enum OpponentType {
  Computer = "Computer",
  Human = "Human",
}

export enum UndoMove {
  None = "None",
  Single = "Single",
  Full = "Full",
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

export enum StateType {
  Paused = "Paused",
  Playing = "Playing",
  Win = "Win",
  Draw = "Draw",
}

export type GameState =
  | { state: StateType.Paused }
  | { state: StateType.Playing }
  | { state: StateType.Draw; reason: DrawReason }
  | { state: StateType.Win; side: Color; reason: WinReason };

export enum WinReason {
  Mate = "Mate",
  Timeout = "Timeout",
  Resign = "Resign",
}

export enum DrawReason {
  Agreement = "Agreement",
  Stalemate = "Stalemate",
  HalfMoves = "HalfMoves",
}

export class Game {
  private config?: GameConfig;
  private readonly engine: Engine;
  private readonly ground: Api;
  private readonly resizer: ResizeObserver;
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  private undidMove?: Color;
  private coronationPosition?: string;
  private validMoves?: ValidMoves;
  private plyIncrement = 0;
  private showAnalysis = true;
  private opponent = OpponentType.Computer;
  private myColor: Color = "white";
  private score?: Score;
  private undo: UndoMove = UndoMove.Single;
  currentMove?: number;
  state: GameState = { state: StateType.Paused };
  moves: Move[] = [];
  isThinking = false;
  bottomColor: Color = "black";
  readonly clocks: Clocks = {
    used: true,
    white: new Clock(() => this.onTimeout("white")),
    black: new Clock(() => this.onTimeout("black")),
  };
  fen: Fen = null!;
  premove?: { sources: Key[]; target: Key };
  selected?: Key;

  get gameScore(): Score | undefined {
    if (this.showAnalysis) {
      return this.score;
    }
    return undefined;
  }

  get turnColor(): Color {
    return this.fen.color;
  }

  constructor(private readonly element: HTMLElement) {
    this.onMove = this.onMove.bind(this);
    this.onSelect = this.onSelect.bind(this);

    this.engine = new Engine(this.clocks);
    this.engine.on(EngineEvent.Score, this.setScore);

    this.ground = Chessground(element, {
      geometry: dimension.dim10x10,
      variant: "chess",
      autoCastle: false,
      resizable: true,
      movable: {
        free: false,
        showDests: true,
      },
      events: {
        move: this.onMove,
        select: this.onSelect,
      },
    });

    this.resizer = new ResizeObserver(this.redraw);
    this.resizer.observe(element);
    this.redraw();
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

  private onTimeout(loser: Color) {
    if (this.clocks.used && this.isPlaying) {
      this.setState({
        state: StateType.Win,
        side: opposite(loser),
        reason: WinReason.Timeout,
      });
    }
  }

  private redraw = () => {
    this.ground.redrawAll();
    cloneAddressRows(this.element);
  };

  dispose() {
    this.disposed = true;
    this.listeners.clear();
    this.engine.off(EngineEvent.Score, this.setScore);
    this.resizer.disconnect();
    this.stop();
    this.ground.destroy();
  }

  serialize(): SerializedState {
    assert(this.config);

    return {
      version: 1,
      state: this.state,
      undo: this.undo,
      clocks: {
        white: {
          remaining: this.clocks.white.remainingMs,
          total: this.clocks.white.totalMs,
        },
        black: {
          remaining: this.clocks.black.remainingMs,
          total: this.clocks.black.totalMs,
        },
      },
      config: this.config,
      moves: [...this.moves],
    };
  }

  get canUndoLastMove(): boolean {
    return this.canUndo(this.moves.length - 2);
  }

  undoLastMove = () => {
    this.undoMove(this.moves.length - 2);
  };

  canUndo = (moveNumber: number): boolean => {
    const move = this.moves[moveNumber];
    if (!move) {
      return false;
    }
    // Если игра завершена — даём возможность изучать историю
    if (!this.isPlaying) {
      return true;
    }
    // Если играем с движком — отменять можно только во время своего хода
    if (this.isOpponentAComputer && this.turnColor !== this.myColor) {
      return false;
    }
    if (this.undo === UndoMove.None) {
      return false;
    }
    // Нам нужна возможность вытаскивать fen из предыдущих двух ходов
    if (moveNumber < 2) {
      return false;
    }
    // Отмена только своих ходов
    if (move.color !== this.turnColor) {
      return false;
    }
    if (this.undo === UndoMove.Single) {
      // Если недавно отменяли — больше нельзя
      if (this.undidMove === this.turnColor) {
        return false;
      }
      // Отмена только последнего хода
      if (moveNumber < this.moves.length - 2) {
        return false;
      }
    }
    return true;
  };

  undoMove = async (moveNumber: number) => {
    if (!this.canUndo(moveNumber)) {
      return;
    }

    this.currentMove = moveNumber;

    const undoMove = this.moves[moveNumber];
    assert(undoMove);

    // Если не играем — больше ничего делать не нужно,
    // даём спокойно изучать историю вперёд/назад.
    if (!this.isPlaying) {
      this.notifyChange();
      if (!(await this.setFen(undoMove.fen))) {
        return;
      }
      this.ground.setShapes([
        { orig: undoMove.from, dest: undoMove.to, brush: "blue" },
      ]);
      this.ground.set({ check: undoMove.check || undoMove.mate });
      return;
    }

    const prevMove = this.moves[moveNumber - 1];
    const prevPrevMove = this.moves[moveNumber - 2];

    if (undoMove && prevMove && prevPrevMove) {
      // Удаляем всё, начиная с предыдущего шага
      this.moves.splice(moveNumber - 1);

      // Останавливаем все часы — если белые отменяют свой ход,
      // это не повод зачислять лишнее время чёрным.
      this.clocks.white.stop();
      this.clocks.black.stop();
      this.notifyChange();

      // Повторяем последний шаг, который нужно сохранить
      if (!(await this.setFen(prevPrevMove.fen))) {
        return;
      }
      this.undidMove = undoMove.color;
      this.ground.move(prevMove.from, prevMove.to);
      this.notifyChange();
    }
  };

  private setScore = (score: Score) => {
    this.score = score;
    this.notifyChange();
  };

  get isOpponentAComputer(): boolean {
    return this.opponent === OpponentType.Computer;
  }

  get isOpponentHuman(): boolean {
    return !this.isOpponentAComputer;
  }

  get topColor(): Color {
    return opposite(this.bottomColor);
  }

  get hasWon(): boolean {
    return (
      !this.isPlaying &&
      (this.isOpponentHuman ||
        (this.state.state === StateType.Win &&
          this.state.side === this.myColor))
    );
  }

  get isPlaying(): boolean {
    return this.state.state === StateType.Playing;
  }

  get isMate(): boolean {
    return (
      this.state.state === StateType.Win && this.state.reason === WinReason.Mate
    );
  }

  get isMyTurn(): boolean {
    return (
      this.isPlaying &&
      (this.turnColor === this.myColor || this.isOpponentHuman)
    );
  }

  get canOfferDraw(): boolean {
    return Boolean(
      this.isOpponentAComputer &&
        this.isPlaying &&
        this.moves.length >= drawMinMoves &&
        this.score
    );
  }

  private setState(state: GameState) {
    this.state = state;

    if (!this.isPlaying) {
      this.ground.stop();
      this.clocks.black.stop();
      this.clocks.white.stop();
      this.ground.set({
        movable: { color: undefined },
      });
      this.currentMove = this.moves.length ? this.moves.length - 1 : undefined;
    }
    this.notifyChange();
  }

  private locatePiece(role: Role, color: Color): Key | undefined {
    const { pieces } = this.ground.state;

    for (const [key, piece] of Object.entries(pieces)) {
      if (piece && piece.role === role && piece.color === color) {
        return key as Key;
      }
    }

    return undefined;
  }

  select(selected?: Key) {
    this.ground.set({ selected });
  }

  private onSelect(_key: Key) {
    const { state } = this.ground;
    if (state.selected) {
      const piece = state.pieces[state.selected];
      playSelectSound(piece);
    }
    this.selected = state.selected;
  }

  private async detectCheck(): Promise<Color | undefined> {
    const { pieces } = this.ground.state;
    const position = this.coronationPosition ?? this.fen.to;

    for (const key of await this.engine.checkers(position)) {
      const piece = pieces[key];
      if (piece) {
        const check = opposite(piece.color);
        this.ground.set({ check });
        return check;
      }
    }

    this.ground.set({ check: false });

    return undefined;
  }

  private async onMove(
    orig: Key,
    dest: Key,
    capturedPiece?: Piece,
    engineMove?: BestMove
  ) {
    if (!this.isPlaying) {
      return;
    }

    this.premove = undefined;
    if (this.currentMove !== undefined) {
      this.currentMove = undefined;
      this.notifyChange();
    }
    const mover = this.turnColor;

    if (!capturedPiece) {
      const enpTo = this.fen.enPassant?.to;
      if (enpTo) {
        const [destFile, destRank] = dest;
        const [enpFile, enpRank] = enpTo;
        if (destFile === enpFile) {
          // Have we moved behind the pawn?
          const expectedSign = this.turnColor === "white" ? 1 : -1;
          const sign = Math.sign(Number(destRank) - Number(enpRank));
          if (sign === expectedSign) {
            capturedPiece = {
              color: opposite(this.turnColor),
              role: pieces.pawn,
            };
          }
        }
      }
    }

    const promotion = engineMove
      ? engineMove.promotion
      : await this.checkPawnPromotions(orig, dest);
    if (!this.isPlaying) {
      return;
    }

    const token = `${engineMove?.coronation || ""}${orig}${dest}${promotion || ""}`;
    const position = this.coronationPosition
      ? `${this.coronationPosition} ${token}`
      : `${this.fen.to} moves ${token}`;
    const nextFen = await this.engine.fen(position);
    if (!this.isPlaying) {
      return;
    }
    if (nextFen.color === mover) {
      console.error("Engine did not apply move:", token);
      this.applyFen(this.fen);
      this.setState({ state: StateType.Paused });
      return;
    }

    this.applyFen(nextFen);
    this.notifyChange();
    if (capturedPiece) {
      await this.checkRoyaltyPromotions(capturedPiece);
    }
    if (!this.isPlaying) {
      return;
    }

    // FEN alone cannot tell the engine that the queen was just captured.
    this.coronationPosition =
      this.isOpponentAComputer &&
      this.turnColor !== this.myColor &&
      capturedPiece?.role === pieces.queen &&
      this.fen.princess[this.turnColor]
        ? position
        : undefined;

    playMoveSound();
    if (mover === this.undidMove) {
      this.undidMove = undefined;
    }

    this.ground.set({
      check: false,
      drawable: { shapes: [] },
    });

    const move: Move = {
      from: orig,
      to: dest,
      captured: capturedPiece,
      piece: this.ground.state.pieces[dest]!,
      color: mover,
      fen: this.fen.to,
      coronationPosition: this.coronationPosition,
      mate: false,
      check: false,
    };

    if (this.clocks.used) {
      const prevClock = this.clocks[mover];
      prevClock.stop();
      prevClock.add(this.plyIncrement);
      this.clocks[this.turnColor].continue();
    }

    const check = await this.detectCheck();
    if (this.isPlaying) {
      await this.detectEndGame(check);
    }

    move.check = Boolean(check);
    move.mate = this.isMate;
    this.moves.push(move);
    this.notifyChange();

    if (!this.isPlaying) {
      return;
    }

    await this.makeOpponentMove();
  }

  private async checkRoyaltyPromotions({ color, role }: Piece) {
    // Движок не проверяем — он сам выполняет замену своих фигур
    if (!this.isMyTurn) {
      return;
    }

    // Срубили принцессу — её больше нельзя превратить
    if (role === pieces.princess) {
      this.fen.princess[color] = false;
      this.fen.to = fenToString(this.fen);
    }

    // Если срубили ферзя — пробуем поднять принцессу в ферзя
    if (role === pieces.queen) {
      if (!this.fen.princess[color]) {
        return;
      }
      this.fen.princess[color] = false;
      this.fen.to = fenToString(this.fen);
      const princessLocation = this.locatePiece(pieces.princess, color);
      if (!princessLocation) {
        return;
      }
      const promote = await confirmPrincessPromotion();
      if (!promote) {
        return;
      }
      // Подменяем принцессу на ферзя и обновляем FEN
      this.ground.setPieces({
        [princessLocation]: {
          role: pieces.queen,
          color: color,
          promoted: true,
        },
      });
      this.fen.pieces = fixBoardFen(this.ground.getFen());
      this.fen.to = fenToString(this.fen);
    }
  }

  private async checkPawnPromotions(
    orig: Key,
    dest: Key
  ): Promise<Letter | undefined> {
    const promotions = this.validMoves?.promotions;
    if (promotions && this.isMyTurn) {
      const available = promotions[orig + dest];
      if (available?.length) {
        return await choosePromotion(this.turnColor, available);
      }
    }
    return undefined;
  }

  private async hasMoves(color: Color): Promise<boolean> {
    await this.updateValidMoves({ ...this.fen, color });
    return !(this.validMoves && isEmpty(this.validMoves.destinations));
  }

  private async detectEndGame(check?: Color) {
    assert(this.isPlaying);

    // 50 полуходов — ничья
    if (this.fen.halfMoves >= drawHalfMoves) {
      this.setState({ state: StateType.Draw, reason: DrawReason.HalfMoves });
      return;
    }

    // У текущей стороны есть возможные ходы — игра не закончена
    if (await this.hasMoves(this.turnColor)) {
      return;
    }

    const opponent = opposite(this.turnColor);

    // Если у противника есть ходы — смотрим, находится ли король под шахом
    if (await this.hasMoves(opponent)) {
      if (check) {
        // Король под шахом, мы проиграли
        this.setState({
          state: StateType.Win,
          side: opponent,
          reason: WinReason.Mate,
        });
      } else {
        // Шаха нет, ничья
        this.setState({ state: StateType.Draw, reason: DrawReason.Stalemate });
      }
    } else {
      // У противника тоже нет ходов — ничья
      this.setState({ state: StateType.Draw, reason: DrawReason.Stalemate });
    }
  }

  async restoreGame(state: SerializedState) {
    assert(!this.isPlaying);

    if (state.version !== 1) {
      throw new Error("invalid state version " + state.version);
    }

    if (!(await this.assignConfig(state.config))) {
      return;
    }

    this.moves = [...state.moves];
    this.currentMove = state.moves.length ? state.moves.length - 1 : undefined;
    this.undo = state.undo;
    this.clocks.white.set(
      state.clocks.white.remaining,
      state.clocks.white.total
    );
    this.clocks.black.set(
      state.clocks.black.remaining,
      state.clocks.black.total
    );

    const lastMove = state.moves.at(-1);
    const startFen = state.config.fen || fens.start;
    if (!(await this.setFen(lastMove?.fen || startFen))) {
      return;
    }

    this.setState(state.state);

    if (this.isPlaying) {
      if (
        this.isOpponentAComputer &&
        this.turnColor !== this.myColor &&
        lastMove?.captured?.role === pieces.queen &&
        this.fen.princess[this.turnColor]
      ) {
        const previousFen = state.moves.at(-2)?.fen || startFen;
        const previousPieces = read(parseFen(previousFen).pieces);
        const movedPawn = previousPieces[lastMove.from]?.role === pieces.pawn;
        const promotion =
          movedPawn && lastMove.piece.role !== pieces.pawn
            ? lastMove.piece.role[0]
            : "";
        const position =
          lastMove.coronationPosition ??
          `${previousFen} moves ${lastMove.from}${lastMove.to}${promotion}`;
        if ((await this.engine.fen(position)).to === this.fen.to) {
          this.coronationPosition = position;
        }
      }
      await this.updateValidMoves(this.fen);
      if (this.isPlaying && this.clocks.used) {
        this.clocks[this.turnColor].continue();
      }
      await this.makeOpponentMove();
    }
  }

  private async assignConfig(config: GameConfig): Promise<boolean> {
    await this.engine.newGame({
      depth: config.depth > depth.max ? undefined : config.depth,
      threads: numCpus(),
      moveTime: config.plyTime,
    });
    if (this.disposed) {
      this.engine.quit();
      return false;
    }

    this.config = config;
    this.opponent = config.opponent;
    this.bottomColor = this.isOpponentAComputer ? config.myColor : "white";
    this.myColor = config.myColor;
    this.undo = config.undo;
    this.showAnalysis = config.showAnalysis;
    this.plyIncrement = secToMs(config.plyIncrement);
    this.moves = [];

    this.clocks.used = config.totalTime > 0;
    if (this.clocks.used) {
      this.clocks.white.set(secToMs(config.totalTime));
      this.clocks.black.set(secToMs(config.totalTime));
    }

    this.ground.set({
      orientation: this.bottomColor,
      movable: { color: this.bottomColor },
      lastMove: undefined,
    });
    return true;
  }

  async newGame(config: GameConfig) {
    assert(!this.isPlaying);

    this.currentMove = undefined;
    if (!(await this.assignConfig(config))) {
      return;
    }
    if (!(await this.setFen(config.fen || fens.start))) {
      return;
    }

    this.setState({ state: StateType.Playing });
    await this.updateValidMoves(this.fen);

    await this.makeOpponentMove();
  }

  private async setFen(fen: string): Promise<boolean> {
    this.coronationPosition = undefined;
    const position = await this.engine.fen(fen);
    if (this.disposed) {
      this.engine.quit();
      return false;
    }
    this.applyFen(position);
    return true;
  }

  private applyFen(fen: Fen) {
    this.fen = fen;
    this.ground.set({
      fen: this.fen.pieces,
      turnColor: this.turnColor,
    });
    if (this.isOpponentHuman) {
      this.ground.set({
        movable: { color: this.turnColor },
      });
    }
  }

  private async updateValidMoves(fen: Fen) {
    const position =
      fen.color === this.turnColor && this.coronationPosition
        ? this.coronationPosition
        : fenToString(fen);
    const validMoves = await this.engine.validMoves(position);
    if (this.disposed) {
      this.engine.quit();
      return;
    }
    this.validMoves = validMoves;

    this.ground.set({
      movable: {
        dests: this.validMoves.destinations,
      },
    });
  }

  finishMove(source: Key) {
    const { premove } = this;
    if (premove?.sources.includes(source)) {
      this.move(source, premove.target);
    }
    this.premove = undefined;
  }

  setMove(sources: Key[], target: Key) {
    assert(sources.length > 1);

    this.ground.setShapes(
      sources.map((source) => ({
        orig: source,
        dest: target,
        brush: "blue",
      }))
    );

    this.premove = { sources, target };
  }

  move(from: Key, to: Key) {
    if (this.isMyTurn && this.validMovesTo(to).includes(from)) {
      this.ground.move(from, to);
    }
  }

  validMovesTo(to: Key): Key[] {
    const destinations = this.validMoves?.destinations;
    if (!destinations) {
      return [];
    }
    return Object.entries(destinations)
      .map(([source, targets]) => (targets.includes(to) ? source : null))
      .filter(Boolean) as Key[];
  }

  private setThinking(enabled: boolean) {
    this.isThinking = enabled;
    this.notifyChange();
  }

  async getHint(): Promise<BestMove | undefined> {
    this.setThinking(true);
    try {
      const move = await this.engine.calculateMove(this.fen.to);
      if (move) {
        this.ground.selectSquare(move.from);
        this.ground.setShapes([
          {
            orig: move.from,
            dest: move.to,
            brush: "green",
          },
        ]);
      }
      return move;
    } finally {
      this.setThinking(false);
    }
  }

  async offerDraw() {
    assert(this.opponent === OpponentType.Computer);

    if (!this.canOfferDraw) {
      return false;
    }
    assert(this.score);

    this.setThinking(true);
    try {
      await this.engine.calculateMove(this.fen.to);
    } finally {
      this.setThinking(false);
    }

    if (this.score.type === ScoreType.Mate) {
      return false;
    }

    assert(this.score.type === ScoreType.Chances);

    if (this.score.value >= 20) {
      return false;
    }

    this.setState({ state: StateType.Draw, reason: DrawReason.Agreement });

    return true;
  }

  resign = () => {
    if (this.isPlaying) {
      const loser = this.isOpponentHuman ? this.turnColor : this.myColor;
      this.setState({
        state: StateType.Win,
        side: opposite(loser),
        reason: WinReason.Resign,
      });
    }
  };

  private async makeOpponentMove() {
    if (
      !this.isPlaying ||
      this.isOpponentHuman ||
      this.turnColor === this.myColor
    ) {
      return;
    }

    this.setThinking(true);
    try {
      const position = this.coronationPosition ?? this.fen.to;
      const move = await this.engine.calculateMove(position);
      if (move && this.isPlaying) {
        const captured = this.ground.state.pieces[move.to];
        await this.onMove(move.from, move.to, captured, move);
      }
    } finally {
      this.setThinking(false);
    }
  }

  stopThinking = async () => {
    if (this.isThinking) {
      await this.engine.stopThinking();
    }
  };

  stop() {
    this.setState({ state: StateType.Paused });
    this.engine.quit();
  }
}
