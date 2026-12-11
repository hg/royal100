import { assert } from "../utils/assert.ts";
import {
  checkScore,
  parseBestMove,
  parseCheckersResponse,
  parseFen,
  parseFenResponse,
  parseValidMoves,
} from "../utils/chess.ts";
import { secToMs } from "../utils/time.ts";
import type { Clocks } from "./clock.ts";
import type { BestMove, EngineOptions, GameEngine, Score } from "./engineTypes.ts";

export { fenToString, fixBoardFen } from "../utils/chess.ts";
export type { Destinations, Fen, GameEngine, Promotions, ValidMoves } from "./engineTypes.ts";

export interface EngineTransport {
  postMessage(command: string): void;
  addMessageListener(listener: (data: string) => void): void;
  removeMessageListener(listener: (data: string) => void): void;
  terminate(): void;
}

interface Connection {
  worker: EngineTransport;
  onMessage: (data: string) => void;
  receive?: (line: string) => void;
}

interface SearchRequest {
  stopRequested: boolean;
  worker?: EngineTransport;
}

interface EngineSession {
  controller: AbortController;
  options: EngineOptions;
  connection?: Connection;
  pending?: Promise<void>;
  searches: Set<SearchRequest>;
}

type ReadReply<T> = (line: string) => T | undefined;

const commandTimeout = 5000;
class EngineTimeout extends Error {}

function waitUnlessAborted<T>(
  pending: PromiseLike<T>,
  signal: AbortSignal,
  discard?: (value: T) => void
): Promise<T> {
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  const result = Promise.resolve(pending).then((value) => {
    if (signal.aborted) {
      discard?.(value);
      throw signal.reason;
    }
    return value;
  });
  return Promise.race([aborted, result]).finally(() => signal.removeEventListener("abort", onAbort));
}

// `undefined` means this line isn't a reply to the request; `null` is a no-move reply.
function readBestMove(line: string): BestMove | null | undefined {
  return /^bestmove (?:\(none\)|none|0000)(?:\s|$)/.test(line) ? null : parseBestMove(line);
}

function searchCommand(options: EngineOptions, clocks: Clocks): string {
  const args: string[] = [];
  if (options.depth) {
    args.push("depth", String(options.depth));
  }
  if (options.moveTime) {
    args.push("movetime", String(Math.ceil(secToMs(options.moveTime))));
  }
  if (clocks.used) {
    const increment = String(Math.round(secToMs(options.increment ?? 0)));
    args.push(
      "wtime", String(Math.ceil(clocks.white.remainingMs)),
      "btime", String(Math.ceil(clocks.black.remainingMs)),
      "winc", increment, "binc", increment,
    );
  }
  return args.length ? `go ${args.join(" ")}` : "go infinite";
}

export class Engine implements GameEngine {
  private readonly clocks: Clocks;
  private readonly createWorker: () => PromiseLike<EngineTransport>;
  private readonly threads?: number;
  private session?: EngineSession;
  private readonly scoreEvents = new EventTarget();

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
    const onScore = (event: Event) => listener((event as CustomEvent<Score>).detail);
    this.scoreEvents.addEventListener("score", onScore);
    return () => this.scoreEvents.removeEventListener("score", onScore);
  }

  async newGame(options: EngineOptions) {
    this.quit();
    const session: EngineSession = {
      controller: new AbortController(),
      options: { ...options },
      searches: new Set(),
    };
    this.session = session;
    await this.enqueue(session, () => this.connect(session));
  }

  async calculateMove(position: string): Promise<BestMove | undefined> {
    const session = this.session;
    assert(session);
    const search: SearchRequest = { stopRequested: false };
    session.searches.add(search);
    try {
      const reply = await this.query(
        position, (options) => searchCommand(options, this.clocks), readBestMove, search
      );
      return reply ?? undefined;
    } finally {
      // Also release searches that were cancelled before reaching the worker.
      session.searches.delete(search);
    }
  }

  checkers(position: string) {
    return this.query(position, "checkers", parseCheckersResponse);
  }

  async fen(position: string) {
    return parseFen(await this.query(position, "fen", parseFenResponse));
  }

  validMoves(position: string) {
    return this.query(position, "valid_moves", parseValidMoves);
  }

  stopThinking() {
    const search = this.session?.searches.values().next().value;
    if (search && !search.stopRequested) {
      search.stopRequested = true;
      if (search.worker) {
        try {
          this.postCommand(search.worker, "stop");
        } catch (error) {
          search.stopRequested = false;
          throw error;
        }
      }
    }
  }

  quit() {
    const session = this.session;
    if (session) {
      this.session = undefined;
      session.controller.abort();
      this.disconnect(session);
    }
  }

  // Replies do not carry request IDs and every query changes the worker's position.
  // Keep the entire position/query pair (including retries) in the same queue slot.
  private async enqueue<T>(session: EngineSession, action: () => Promise<T>): Promise<T> {
    const { signal } = session.controller;
    const previous = session.pending;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    session.pending = pending;
    try {
      if (previous) {
        await waitUnlessAborted(previous, signal);
      }
      signal.throwIfAborted();
      return await action();
    } finally {
      if (session.pending === pending) {
        session.pending = undefined;
      }
      release();
    }
  }

  private async query<T>(
    position: string,
    command: string | ((options: EngineOptions) => string),
    readReply: ReadReply<T>,
    search?: SearchRequest
  ): Promise<T> {
    const session = this.session;
    assert(session);
    const setPosition = `position fen ${position.replaceAll(":", "10")}`;
    const timeout = search ? 0 : commandTimeout;
    return this.enqueue(session, async () => {
      while (true) {
        if (!session.connection) {
          await this.connect(session);
        }
        const request = typeof command === "string" ? command : command(session.options);
        try {
          return await this.send(session, [setPosition, request], readReply, timeout, search);
        } catch (error) {
          if (!(error instanceof EngineTimeout)) {
            throw error;
          }
          this.disconnect(session);
        }
      }
    });
  }

  private async connect(session: EngineSession) {
    const { signal } = session.controller;
    while (true) {
      signal.throwIfAborted();
      const worker = await waitUnlessAborted(this.createWorker(), signal, (lateWorker) => lateWorker.terminate());
      // Abort may also land after the wait resolves but before this continuation.
      if (signal.aborted) {
        worker.terminate();
        signal.throwIfAborted();
      }
      const connection: Connection = {
        worker,
        onMessage: (data) => this.onDataReceived(session, connection, data),
      };
      session.connection = connection;
      try {
        worker.addMessageListener(connection.onMessage);
        if (this.threads) {
          this.postCommand(worker, `setoption name Threads value ${this.threads}`);
        }
        await this.send(session, ["ucinewgame", "isready"], (line) =>
          line === "readyok" ? true : undefined, commandTimeout
        );
        return;
      } catch (error) {
        this.disconnect(session);
        if (!(error instanceof EngineTimeout)) {
          throw error;
        }
      }
    }
  }

  private disconnect(session: EngineSession) {
    const connection = session.connection;
    if (connection) {
      session.connection = undefined;
      connection.worker.removeMessageListener(connection.onMessage);
      connection.worker.terminate();
    }
  }

  private onDataReceived(session: EngineSession, connection: Connection, data: string) {
    for (const line of data.split(/\r?\n/)) {
      if (session.connection !== connection) {
        return;
      }
      console.log("response:", line);
      const score = checkScore(line);
      if (score) {
        this.scoreEvents.dispatchEvent(new CustomEvent("score", { detail: score }));
      } else {
        connection.receive?.(line);
      }
    }
  }

  private postCommand(worker: EngineTransport, command: string) {
    console.log("request:", command);
    worker.postMessage(command);
  }

  private send<T>(
    session: EngineSession,
    commands: string[],
    readReply: ReadReply<T>,
    timeoutMs: number,
    search?: SearchRequest
  ): Promise<T> {
    const { signal } = session.controller;
    signal.throwIfAborted();
    const connection = session.connection;
    assert(connection);
    return new Promise<T>((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(timeout);
        connection.receive = undefined;
        signal.removeEventListener("abort", onAbort);
        if (search) {
          session.searches.delete(search);
        }
      };
      const fail = (error: unknown) => {
        cleanup();
        reject(error);
      };
      const onAbort = () => fail(signal.reason);
      connection.receive = (line) => {
        const value = readReply(line);
        if (value !== undefined) {
          cleanup();
          resolve(value);
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (timeoutMs) {
        timeout = setTimeout(() => {
          fail(new EngineTimeout(`Timed out waiting for ${commands.at(-1)}`));
        }, timeoutMs);
      }
      try {
        for (const command of commands) {
          signal.throwIfAborted();
          this.postCommand(connection.worker, command);
        }
        // A synchronous bestmove may already have completed the search.
        if (search && session.searches.has(search)) {
          search.worker = connection.worker;
          if (search.stopRequested) {
            this.postCommand(connection.worker, "stop");
          }
        }
      } catch (error) {
        fail(error);
        this.disconnect(session);
      }
    });
  }
}
