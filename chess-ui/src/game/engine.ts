import type { Color, FEN, Key } from "chessgroundx/types";
import type { Clocks } from "./game.ts";
import { assert } from "../utils/assert.ts";
import {
  checkScore,
  parseBestMove,
  parseCheckersResponse,
  parseFen,
  parseFenResponse,
  parseValidMoves,
} from "../utils/chess.ts";
import type { BestMove, Score } from "../utils/chess.ts";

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

interface CastlingAvailability {
  K: boolean;
  Q: boolean;
}

export interface Fen {
  to: string;
  pieces: string;
  color: Color;
  castling: {
    [key in Color]: CastlingAvailability;
  };
  princess: {
    [key in Color]: boolean;
  };
  enPassant?: {
    from: Key;
    to: Key;
  };
  halfMoves: number;
  fullMoves: number;
}

export function fixBoardFen(fen: FEN): FEN {
  // Движок парсит `10` как `1 0`, поэтому подменяем на две пятёрки
  // (можно заменить на любую другую пару x + y = 10).
  return fen.replaceAll("10", "55");
}

export function fenToString(f: Fen): string {
  return [
    f.pieces,
    f.color[0],
    (f.castling.white.K ? "K" : "") +
      (f.castling.white.Q ? "Q" : "") +
      (f.castling.black.K ? "k" : "") +
      (f.castling.black.Q ? "q" : "") || "-",
    (f.princess.white ? "S" : "") + (f.princess.black ? "s" : "") || "-",
    f.enPassant ? f.enPassant.from + f.enPassant.to : "-",
    f.halfMoves,
    f.fullMoves,
  ].join(" ");
}

interface Options {
  depth?: number;
  moveTime?: number;
}

export interface GameEngine {
  newGame(options: Options): Promise<void>;
  calculateMove(position: string): Promise<BestMove | undefined>;
  checkers(position: string): Promise<Key[]>;
  fen(position: string): Promise<Fen>;
  validMoves(position: string): Promise<ValidMoves>;
  subscribeScore(listener: (score: Score) => void): () => void;
  stopThinking(): void;
  quit(): void;
}

export interface EngineTransport {
  postMessage(command: string): void;
  addMessageListener(listener: (data: string) => void): void;
  removeMessageListener(listener: (data: string) => void): void;
  terminate(): void;
}

const EngineEvent = {
  Fen: "Fen",
  Checkers: "Checkers",
  Ready: "Ready",
  Score: "Score",
  BestMove: "BestMove",
  ValidMoves: "ValidMoves",
} as const;
type EngineEvent = (typeof EngineEvent)[keyof typeof EngineEvent];

const commandTimeout = 5000;

class EngineTimeout extends Error {}

export class Engine implements GameEngine {
  private readonly clocks: Clocks;
  private readonly createWorker: () => PromiseLike<EngineTransport>;
  private readonly threads?: number;
  private worker?: EngineTransport;
  private session?: AbortController;
  private options?: Options;
  private readonly events = new EventTarget();

  constructor(
    clocks: Clocks,
    createWorker: () => PromiseLike<EngineTransport>,
    threads?: number
  ) {
    this.clocks = clocks;
    this.createWorker = createWorker;
    this.threads = threads;
  }

  subscribeScore(listener: (score: Score) => void): () => void {
    const onScore = (event: Event) => {
      listener((event as CustomEvent<Score>).detail);
    };
    this.events.addEventListener(EngineEvent.Score, onScore);
    return () => this.events.removeEventListener(EngineEvent.Score, onScore);
  }

  async newGame({ moveTime, ...options }: Options) {
    this.quit();
    this.session = new AbortController();
    this.options = {
      ...options,
      moveTime: moveTime ? moveTime * 1000 : undefined,
    };
    await this.restartEngine(this.session.signal);
  }

  calculateMove(position: string): Promise<BestMove | undefined> {
    assert(this.options);
    const args: string[] = [];
    if (this.options.depth) {
      args.push("depth", String(this.options.depth));
    }
    if (this.options.moveTime) {
      args.push("movetime", String(this.options.moveTime));
    }
    if (this.clocks.used) {
      args.push(
        "wtime", String(Math.ceil(this.clocks.white.remainingMs)),
        "btime", String(Math.ceil(this.clocks.black.remainingMs))
      );
    }
    return this.query(EngineEvent.BestMove, position, ["go", ...args].join(" "), 0);
  }

  checkers(position: string): Promise<Key[]> {
    return this.query(EngineEvent.Checkers, position, "checkers");
  }

  async fen(position: string): Promise<Fen> {
    const fen = await this.query<string>(EngineEvent.Fen, position, "fen");
    return parseFen(fen);
  }

  validMoves(position: string): Promise<ValidMoves> {
    return this.query(EngineEvent.ValidMoves, position, "valid_moves");
  }

  stopThinking() {
    if (this.worker) {
      this.postCommand(this.worker, "stop");
    }
  }

  quit() {
    this.session?.abort();
    this.session = undefined;
    this.closeWorker();
  }

  private closeWorker() {
    this.worker?.removeMessageListener(this.onDataReceived);
    this.worker?.terminate();
    this.worker = undefined;
  }

  private async restartEngine(signal: AbortSignal) {
    while (true) {
      signal.throwIfAborted();
      this.closeWorker();
      const worker = await this.createWorker();
      if (signal.aborted) {
        worker.terminate();
        signal.throwIfAborted();
      }
      this.worker = worker;
      worker.addMessageListener(this.onDataReceived);
      if (this.threads) {
        this.postCommand(worker, `setoption name Threads value ${this.threads}`);
      }
      try {
        await this.send(EngineEvent.Ready, ["ucinewgame", "isready"], signal);
        return;
      } catch (error) {
        if (!(error instanceof EngineTimeout)) {
          throw error;
        }
      }
    }
  }

  private async query<T>(event: EngineEvent, position: string, command: string, timeout = commandTimeout): Promise<T> {
    const signal = this.session?.signal;
    assert(signal);
    const normalized = position.replaceAll(":", "10");
    while (true) {
      try {
        return await this.send(event, [`position fen ${normalized}`, command], signal, timeout);
      } catch (error) {
        if (!(error instanceof EngineTimeout)) {
          throw error;
        }
        await this.restartEngine(signal);
      }
    }
  }

  private onDataReceived = (data: string) => {
    for (const line of data.split(/\r?\n/)) {
      console.log("response:", line);

      if (line === "readyok") {
        this.events.dispatchEvent(new CustomEvent(EngineEvent.Ready, { detail: { value: undefined } }));
        continue;
      }

      const checkers = parseCheckersResponse(line);
      if (checkers) {
        this.events.dispatchEvent(new CustomEvent(EngineEvent.Checkers, { detail: { value: checkers } }));
        continue;
      }

      const fen = parseFenResponse(line);
      if (fen) {
        this.events.dispatchEvent(new CustomEvent(EngineEvent.Fen, { detail: { value: fen } }));
        continue;
      }

      const validMoves = parseValidMoves(line);
      if (validMoves) {
        this.events.dispatchEvent(new CustomEvent(EngineEvent.ValidMoves, { detail: { value: validMoves } }));
        continue;
      }

      const score = checkScore(line);
      if (score) {
        this.events.dispatchEvent(new CustomEvent(EngineEvent.Score, { detail: score }));
        continue;
      }

      const bestMove = parseBestMove(line);
      if (bestMove || /^bestmove (?:\(none\)|none|0000)(?:\s|$)/.test(line)) {
        this.events.dispatchEvent(new CustomEvent(EngineEvent.BestMove, { detail: { value: bestMove } }));
      }
    }
  };

  private postCommand(worker: EngineTransport, command: string) {
    console.log("request:", command);
    worker.postMessage(command);
  }

  private send<T>(event: EngineEvent, commands: string[], signal: AbortSignal, timeoutMs = commandTimeout) {
    signal.throwIfAborted();
    const worker = this.worker;
    assert(worker);
    return new Promise<T>((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout> | undefined;

      const unsub = () => {
        clearTimeout(timeout);
        this.events.removeEventListener(event, onResponse);
        signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        unsub();
        reject(signal.reason);
      };
      const onResponse = (response: Event) => {
        unsub();
        resolve((response as CustomEvent<{ value: T }>).detail.value);
      };
      this.events.addEventListener(event, onResponse, { once: true });
      signal.addEventListener("abort", onAbort, { once: true });
      if (timeoutMs) {
        timeout = setTimeout(() => {
          unsub();
          reject(new EngineTimeout(`Timed out waiting for ${event}`));
        }, timeoutMs);
      }
      try {
        for (const command of commands) {
          this.postCommand(worker, command);
        }
      } catch (error) {
        unsub();
        reject(error);
      }
    });
  }
}
