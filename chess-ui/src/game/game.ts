import type { Color, Key } from "chessgroundx/types";
import { opposite } from "chessgroundx/util.js";
import { assert } from "../utils/assert.ts";
import { depth, drawMinMoves } from "../utils/consts.ts";
import { secToMs } from "../utils/time.ts";
import { Clock } from "./clock.ts";
import { Unavailable } from "./engine.ts";
import * as rules from "./rules.ts";
import { rebuild, restore } from "./checkpoint.ts";
import { fens } from "../utils/consts.ts";
import type { Clocks } from "./clock.ts";
import { ScoreType } from "./engineTypes.ts";
import type { BestMove, Destinations, Fen, GameEngine, Score } from "./engineTypes.ts";
import { inspectPosition, loadGamePosition, prepareMove, recordedPosition } from "./position.ts";
import type { Position, PositionView, PromotionDecisions } from "./position.ts";
import {parseState, type SerializedState} from "./state.ts";
import { DrawReason, isHumanSide, OpponentType, StateType, UndoMove, WinReason } from "./types.ts";
import type { GameConfig, GameState, Move } from "./types.ts";

export { defaultConfig, DrawReason, OpponentType, StateType, UndoMove, WinReason } from "./types.ts";
export type { GameConfig, GameState, Move } from "./types.ts";
export type { Clocks } from "./clock.ts";

interface GameOptions extends PromotionDecisions {
  createEngine: (clocks: Clocks) => GameEngine;
  now?: () => number;
}

export class Game {
  private branch?: rules.Branch;
  private legacy?: SerializedState["legacy"];
  private pausedSide?: Color;
  private unavailable = false;
  private promoting = false;
  private validating = false;
  private leaving = false;
  checkpointRevision = 0;
  get phase() {
    if (this.leaving) return "leaving";
    if (!this.isPlaying) return "finished";
    if (this.unavailable) return "engineUnavailable";
    if (this.validating) return "validating";
    if (this.promoting) return "choosingPromotion";
    if (this.thinking) return "searching";
    return this.branch && rules.current(this.branch).pending ? "awaitingCoronation" : "ready";
  }

  private now() { return this.options.now?.() ?? performance.now(); }

  private checkpoint() {
    ++this.checkpointRevision;
    this.notifyChange();
  }
  private readonly options: GameOptions;
  private config?: GameConfig;
  private readonly engine: GameEngine;
  private readonly unsubscribeScore: () => void;
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  private operation?: AbortController;
  private undidMove?: Color;
  private score?: Score & { side: Color };
  private undo: UndoMove = UndoMove.Single;
  private history: Move[] = [];
  private position?: Position;
  private result: GameState = { state: StateType.Paused };
  private selectedMove?: number;
  private reviewedPosition?: PositionView;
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
      // The engine reports from the root side's perspective, even for hints.
      this.score = { ...score, side: this.position?.fen.color ?? "white" };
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

  // A game action reads and updates one position, even if it has to wait for
  // several engine replies or a promotion decision before it can commit.
  private async run<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    if (this.disposed || this.operation || this.leaving) {
      return;
    }
    const operation = new AbortController();
    this.operation = operation;
    try {
      this.notifyChange();
      operation.signal.throwIfAborted();
      return await action(operation.signal);
    } catch (error) {
      if (!operation.signal.aborted) {
        if (error instanceof Unavailable && this.isPlaying) {
          this.engine.quit();
          this.unavailable = true;
          this.checkpoint();
          return;
        }
        throw error;
      }
    } finally {
      if (this.operation === operation) this.operation = undefined;
      this.notifyChange();
    }
  }

  get state(): GameState {
    return this.result;
  }

  get fen(): Fen | undefined {
    return (this.reviewedPosition ?? this.position)?.fen;
  }

  get moves(): readonly Move[] {
    return this.history;
  }

  get currentMove(): number | undefined {
    return this.selectedMove;
  }

  get check(): Color | undefined {
    return (this.reviewedPosition ?? this.position)?.check;
  }

  get turnColor(): Color {
    return this.fen?.color ?? "white";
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
    return this.isMyTurn && !this.operation && this.phase === "ready";
  }

  get destinations(): Destinations | undefined {
    return this.position?.validMoves?.destinations;
  }

  get moveChoices() {
    return this.choices;
  }

  get hint(): BestMove | undefined {
    return this.suggestedMove;
  }

  // The display always uses White's perspective, regardless of who searched.
  get gameScore(): Score | undefined {
    if (!this.config?.showAnalysis || !this.score) return;
    const { type, value, side } = this.score;
    // "mate 0" means the root side is already mated.
    const rootValue = type === ScoreType.Mate && value === 0 ? -0 : value;
    return { type, value: side === "black" ? -rootValue : rootValue };
  }

  get hasWon(): boolean {
    return !this.isPlaying && (
      this.config?.opponent === OpponentType.Human ||
      (this.result.state === StateType.Win && isHumanSide(this.config, this.result.side))
    );
  }

  get canOfferDraw(): boolean {
    return this.isPlaying && !this.operation && this.phase === "ready" &&
      this.config?.opponent === OpponentType.Computer &&
      this.history.length >= drawMinMoves && this.score !== undefined;
  }

  get canUndoLastMove(): boolean {
    return this.canUndo(this.history.length - 2);
  }

  canUndo = (index: number): boolean => {
    const move = this.history[index];
    if (!move || this.operation || this.unavailable || this.leaving) {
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
      if (this.isPlaying) {
        assert(this.config);
        const history = this.history.slice(0, index);
        if (this.branch) {
          const branch = await rebuild(this.engine.rules!,this.config.fen || fens.start,history);
          signal.throwIfAborted();
          this.clocks[this.turnColor].stop();
          this.history = history;
          this.branch = branch;
          this.position = rules.view(rules.current(branch));
          this.undidMove = this.turnColor;
          this.selectedMove = undefined;
          this.clearChoices();
          if (this.clocks.used) this.clocks[this.turnColor].continue();
          this.checkpoint();
          await this.playTurns(signal);
          return;
        }
        const view = recordedPosition(history[index - 1]);
        const position = await inspectPosition(this.engine, this.config, history, view, signal);
        signal.throwIfAborted();
        this.history.splice(index);
        this.undidMove = position.fen.color;
        this.position = position;
        this.selectedMove = undefined;
      } else {
        this.reviewedPosition = recordedPosition(this.history[index]);
        this.selectedMove = index;
      }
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
    const config = this.config;
    assert(this.position && config);
    const choices = this.position.validMoves?.promotions[move.from+move.to];
    if (this.isMyTurn && choices?.length) {
      this.promoting = true;
      this.notifyChange();
      try {
        move = {...move, promotion:await this.options.choosePromotion(this.turnColor,choices,signal)};
        signal.throwIfAborted();
      } finally { this.promoting = false; }
    }
    if (this.branch) return this.submit(rules.token(move),false,signal);
    return this.validate(signal, () => this.applyLegacyMove(move,signal));
  }

  private async validate(signal: AbortSignal, play: () => Promise<boolean>) {
    const side = this.turnColor;
    const clock = this.clocks[side];
    const receipt = this.now();
    const running = clock.isActive;
    clock.stop(receipt);
    const deadline = receipt + clock.remainingMs;
    if (running && deadline <= receipt) {
      this.onTimeout(side);
      return false;
    }
    this.validating = true;
    this.pausedSide = running ? side : undefined;
    this.checkpoint();
    let committed = false;
    try {
      signal.throwIfAborted();
      committed = await play();
      return committed;
    } finally {
      if (!signal.aborted) {
        this.validating = false;
        this.pausedSide = undefined;
        if (!committed && running && this.isPlaying) clock.resume(deadline);
        this.checkpoint();
      }
    }
  }

  private submit(action: string, choice: boolean, signal: AbortSignal) {
    return this.validate(signal, async () => {
      const branch = await rules.advance(this.engine.rules!,this.branch!,action,this.history.length);
      signal.throwIfAborted();
      if (!branch) return false;
      const next = rules.current(branch);
      const mover = this.turnColor;
      this.branch = branch;
      this.position = rules.view(next);
      if (choice) {
        const i = this.history.length-1;
        this.history[i] = rules.answered(this.history[i],next);
      } else {
        this.history.push(rules.record(next));
        this.selectedMove = undefined;
        this.clearChoices();
        if (this.undidMove === mover) this.undidMove = undefined;
        if (this.clocks.used) this.clocks[mover].add(secToMs(this.config!.plyIncrement));
      }
      const result = rules.outcome(next);
      if (result) this.finish(result);
      else if (this.clocks.used) this.clocks[next.turn].continue();
      return true;
    });
  }

  private async applyLegacyMove(move: BestMove, signal: AbortSignal): Promise<boolean> {
    const config = this.config;
    assert(this.position && config);
    const prepared = await prepareMove(
      this.engine,
      { position: this.position, config, lastMove: this.history.at(-1) },
      move,
      this.options,
      signal
    );
    signal.throwIfAborted();
    if (!prepared) {
      this.finish({ state: StateType.Paused });
      return false;
    }

    const { position, record, result } = prepared;
    const clock = this.clocks[record.color];
    const wasRunning = clock.isActive;
    clock.stop();
    signal.throwIfAborted();
    if (wasRunning && clock.remainingMs === 0) {
      this.onTimeout(record.color);
      return false;
    }
    this.history.push(record);
    this.position = position;
    this.selectedMove = undefined;
    this.clearChoices();
    if (this.undidMove === record.color) {
      this.undidMove = undefined;
    }
    if (this.clocks.used) {
      clock.add(secToMs(config.plyIncrement));
    }
    if (signal.aborted) {
      return true;
    }
    if (result) {
      this.finish(result);
    } else {
      if (this.clocks.used) {
        this.clocks[position.fen.color].continue();
      }
      this.notifyChange();
    }
    return true;
  }

  private finish(state: GameState) {
    this.unavailable = this.validating = false;
    this.pausedSide = undefined;
    this.result = state;
    this.clocks.white.stop();
    this.clocks.black.stop();
    this.selectedMove = this.history.length ? this.history.length - 1 : undefined;
    this.reviewedPosition = undefined;
    this.clearChoices();
    try {
      this.engine.quit();
    } catch (error) {
      console.error("Could not close the engine session", error);
    }
    this.notifyChange();
  }

  private onTimeout(loser: Color) {
    if (this.clocks.used && this.isPlaying) {
      this.endPlay({ state: StateType.Win, side: opposite(loser), reason: WinReason.Timeout });
    }
  }

  private endPlay(state: GameState) {
    this.operation?.abort();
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
    const position = this.position;
    assert(position);
    this.thinking = true;
    try {
      this.notifyChange();
      signal.throwIfAborted();
      const move = this.branch ? await this.engine.rules!.search(false) : await this.engine.calculateMove(position.command);
      signal.throwIfAborted();
      if (move && "choice" in move) throw new Unavailable();
      return move;
    } finally {
      this.thinking = false;
    }
  }

  async getHint(): Promise<BestMove | undefined> {
    if (!this.canMove || !this.position) {
      return;
    }
    return this.run(async (signal) => {
      this.clearChoices();
      const move = await this.calculateMove(signal);
      signal.throwIfAborted();
      this.suggestedMove = move;
      return move;
    });
  }

  async offerDraw(): Promise<boolean> {
    if (!this.canOfferDraw || !this.position) {
      return false;
    }
    return (await this.run(async (signal) => {
      await this.calculateMove(signal);
      signal.throwIfAborted();
      // The searched position is the player's to move, so negative values favour the computer.
      const score = this.score;
      if (!score || (score.type === ScoreType.Mate ? score.value < 0 : score.value <= -20)) {
        return false;
      }
      this.finish({ state: StateType.Draw, reason: DrawReason.Agreement });
      return true;
    })) ?? false;
  }

  private async playComputerTurns(signal: AbortSignal) {
    if (this.branch) return this.playTurns(signal);
    while (!signal.aborted && this.isPlaying && !this.isMyTurn && this.position) {
      const move = await this.calculateMove(signal);
      signal.throwIfAborted();
      if (!move) {
        this.finish({ state: StateType.Paused });
        return;
      }
      if (!(await this.applyMove(move, signal))) {
        return;
      }
    }
  }

  private async playTurns(signal: AbortSignal) {
    const engine = this.engine.rules!;
    while (this.isPlaying && !signal.aborted) {
      const pending = rules.current(this.branch!).pending;
      if (this.isMyTurn) {
        if (!pending) return;
        const yes = await this.options.confirmPrincessPromotion(signal);
        signal.throwIfAborted();
        if (!await this.submit(yes?"accept":"decline",true,signal)) throw new Unavailable();
        continue;
      }
      this.thinking = true;
      try {
        this.notifyChange();
        const time = this.config!.plyTime;
        const deadline = time ? this.now()+secToMs(time) : undefined;
        let answer = await engine.search(!!pending,deadline);
        signal.throwIfAborted();
        if (pending) {
          if (!answer || !("choice" in answer)) throw new Unavailable();
          const suggestion = answer.reply;
          if (!await this.submit(answer.choice,true,signal)) throw new Unavailable();
          if (!this.isPlaying) return;
          answer = this.clocks.used && !deadline ? undefined : await engine.search(false,deadline);
          signal.throwIfAborted();
          answer ??= rules.fallback(rules.current(this.branch!),suggestion);
        }
        if (!answer || "choice" in answer || !await this.applyMove(answer,signal)) throw new Unavailable();
      } finally { this.thinking = false; }
    }
  }

  retryEngine = async () => {
    if (!this.unavailable || !this.isPlaying || !this.branch) return;
    await this.run(async signal => {
      const config = this.config!;
      await this.engine.newGame(this.engineOptions(config));
      signal.throwIfAborted();
      const branch = this.branch!;
      const states = await this.engine.rules!.replay(branch.checkpoint,
        list => branch.states.every((state,i)=>rules.same(state,list[i])));
      signal.throwIfAborted();
      if (!states) throw new Unavailable();
      const clock = this.clocks[this.turnColor];
      if (clock.isActive && !clock.remainingMs) return this.onTimeout(this.turnColor);
      this.unavailable = false;
      if (this.pausedSide) {
        const side=this.pausedSide;
        this.pausedSide=undefined;
        this.clocks[side].continue();
      }
      this.checkpoint();
      await this.playTurns(signal);
    });
  };

  async newGame(config: GameConfig) {
    assert(!this.isPlaying);
    await this.run((signal) => this.start(config, signal));
  }

  async restoreGame(save: SerializedState) {
    assert(!this.isPlaying);
    if (save.version !== 1 && save.version !== 2) {
      throw new Error("invalid state version " + save.version);
    }
    const decoded = parseState(JSON.stringify(save));
    if (!decoded) throw new Error("Invalid save");
    await this.run((signal) => this.start(decoded.config, signal, decoded));
  }

  private engineOptions(config: GameConfig) {
    return {
      depth: config.depth > depth.max ? undefined : config.depth,
      moveTime: config.plyTime,
      increment: config.plyIncrement,
    };
  }

  private async start(config: GameConfig, signal: AbortSignal, save?: SerializedState) {
    await this.engine.newGame(this.engineOptions(config));
    signal.throwIfAborted();

    const restored = this.engine.rules && save ? await restore(this.engine.rules,save) : undefined;
    this.branch = this.engine.rules ? restored?.branch ?? await rules.initial(this.engine.rules, config.fen || fens.start) : undefined;
    this.legacy = save?.legacy ?? (save?.version===1 ? {version:1,moves:save.moves} : undefined);
    if (this.branch) config={...config,fen:restored?.start ?? rules.current(this.branch).fen};
    const { history, position, state } = this.branch ? {
      history:restored?.history ?? [],position:rules.view(rules.current(this.branch)),
      state:restored?.state ?? rules.outcome(rules.current(this.branch)) ?? {state:StateType.Playing},
    } : await loadGamePosition(this.engine, config, save, signal);
    signal.throwIfAborted();

    this.config = { ...config };
    this.undo = save?.undo ?? config.undo;
    this.history = history;
    this.selectedMove = history.length ? history.length - 1 : undefined;
    this.position = position;
    this.reviewedPosition = undefined;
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
    if (state.state !== StateType.Playing) {
      this.finish({ ...state });
      return;
    }
    this.result = { ...state };
    if ((save?.version===2 ? save.runningSide : save || this.isAuto) && this.isPlaying && this.clocks.used) {
      this.clocks[position.fen.color].continue();
    }
    this.notifyChange();
    await this.playComputerTurns(signal);
  }

  serialize(): SerializedState {
    assert(this.config);
    return {
      version: this.branch ? 2 : 1,
      ...(this.branch && {
        runningSide:this.isPlaying ? this.pausedSide ?? (this.clocks[this.turnColor].isActive ? this.turnColor : null) : null,
        replayCheckpoint:structuredClone(this.branch.checkpoint),
        legacy:this.legacy,
      }),
      state: { ...this.result },
      undo: this.undo,
      clocks: {
        white: { remaining: this.clocks.white.remainingMs, total: this.clocks.white.totalMs },
        black: { remaining: this.clocks.black.remainingMs, total: this.clocks.black.totalMs },
      },
      config: { ...this.config },
      moves: structuredClone(this.history),
    };
  }

  beginExit() {
    this.leaving = true;
    this.operation?.abort();
    this.operation = undefined;
    this.validating = false;
    if (this.isPlaying && !this.unavailable && this.clocks[this.turnColor].isActive) {
      this.pausedSide=this.turnColor;
      this.clocks[this.turnColor].stop();
    }
    this.engine.quit();
    this.notifyChange();
  }

  async cancelExit() {
    this.leaving=false;
    if (this.isPlaying && !this.unavailable) {
      this.unavailable=true;
      await this.retryEngine();
    }
    this.notifyChange();
  }

  stop() {
    this.endPlay({ state: StateType.Paused });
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
