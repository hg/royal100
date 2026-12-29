import { assert } from "../utils/assert.ts";
import {
  checkScore,
  parseBestMove,
  parseBestChoice,
  parseCheckersResponse,
  parseFen,
  parseFenResponse,
  parseValidMoves,
} from "../utils/chess.ts";
import { secToMs } from "../utils/time.ts";
import type { Clocks } from "./clock.ts";
import type { BestChoice, BestMove, EngineOptions, GameEngine, Score, Replay, RulesState } from "./engineTypes.ts";

export { fenToString, fixBoardFen } from "../utils/chess.ts";
export type { Destinations, Fen, GameEngine, Promotions, ValidMoves } from "./engineTypes.ts";

export interface EngineTransport {
  postMessage(command: string): void;
  addMessageListener(listener: (data: string) => void): void;
  removeMessageListener(listener: (data: string) => void): void;
  terminate(): void;
}

export async function offlineWorker(): Promise<EngineTransport> {
  const worker = new Worker("/engine/offline.js", {name: window.__ROYAL100_WASM_MODE ?? "auto"});
  let receive: ((line: string) => void) | undefined;
  worker.onmessage = ({data}) => receive?.(data);
  worker.onerror = worker.onmessageerror = () => receive?.("error worker");
  return {
    addMessageListener(listener) { receive = listener; },
    removeMessageListener() { receive = undefined; },
    postMessage(command) { worker.postMessage(command); },
    terminate() { worker.terminate(); },
  };
}

interface Connection {
  worker: EngineTransport;
  onMessage: (data: string) => void;
  receive?: (line: string) => void;
}

interface SearchRequest {
  stopRequested: boolean;
  worker?: EngineTransport;
  stopTimer?: ReturnType<typeof setTimeout>;
  expire?: () => void;
}

interface EngineSession {
  controller: AbortController;
  options: EngineOptions;
  connection?: Connection;
  pending?: Promise<void>;
  searches: Set<SearchRequest>;
}

type ReadReply<T> = (line: string) => T | undefined;

class EngineTimeout extends Error {}
export class Unavailable extends Error {}

function decodeStates(value: unknown, input: Replay): RulesState[] {
  if (!Array.isArray(value) || value.length !== input.actions.length + 1) throw new Error("Invalid replay");
  for (const [i, s] of value.entries()) {
    if (!s || typeof s.fen !== "string" || s.fen.split(" ").length !== 7 ||
        !["white","black"].includes(s.turn) || parseFen(s.fen).color !== s.turn ||
        !Number.isSafeInteger(s.halfMoves) || !Array.isArray(s.checkers) ||
        !Array.isArray(s.legal) || (i && s.record?.action !== input.actions[i-1]) ||
        (s.pending !== null && (typeof s.pending?.before !== "string" ||
          typeof s.pending?.capture !== "string" || s.legal.join() !== "accept,decline")) ||
        (s.result !== null && (!["Mate","Stalemate","FiftyMoves","InsufficientMaterial"].includes(s.result?.reason) || s.legal.length)) ||
        (!s.result && !s.legal.length) ||
        (!s.pending && !s.legal.every((m: string) => /^[a-j](10|[1-9])[a-j](10|[1-9])[qnbr]?$/.test(m))))
      throw new Error("Malformed rules response");
  }
  return value;
}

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

function positionCommand(fen: string) {
  return `position fen ${fen.replaceAll(":", "10")}`;
}

function searchCommand(options: EngineOptions, clocks: Clocks, remaining?: number): string {
  const args: string[] = [];
  if (options.depth) {
    args.push("depth", String(options.depth));
  }
  if (remaining || options.moveTime) {
    args.push("movetime", String(remaining ?? Math.ceil(secToMs(options.moveTime!))));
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
  readonly rules = this;
  private sequence = 0;
  private readonly now: () => number;
  private readonly limit: number;
  private readonly clocks: Clocks;
  private readonly createWorker: () => PromiseLike<EngineTransport>;
  private readonly threads?: number;
  private session?: EngineSession;
  private readonly scoreEvents = new EventTarget();

  constructor(
    clocks: Clocks,
    createWorker: () => PromiseLike<EngineTransport>,
    threads?: number,
    now = () => performance.now(),
    attemptMs = 5000,
  ) {
    this.clocks = clocks;
    this.createWorker = createWorker;
    this.threads = threads;
    this.now = now;
    this.limit = attemptMs;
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
    await this.bounded(session, async () => {});
  }

  private searchThreads(options: EngineOptions) {
    if (!this.threads) return undefined;
    // Fixed-depth search waits for the main thread's result, so helpers only
    // consume CPU time. With unlimited depth, timed or unbounded searches can
    // end on a helper's result and benefit from the full thread pool.
    return options.depth ? 1 : Math.min(16, Math.max(1, Math.floor(this.threads)));
  }

  async replay(input: Replay, verify: (states: RulesState[]) => boolean, allowPastInsufficientMaterial = false) {
    const session = this.session;
    assert(session);
    return this.bounded(session, async (until) => {
      const id = String(++this.sequence);
      const reply = await this.rpc(session, {
        id, op:"replay", ...input, ...(allowPastInsufficientMaterial && {allowPastInsufficientMaterial}),
      }, until);
      if (reply.code === "illegal_action" || reply.code === "invalid_position") return;
      const states = decodeStates(reply.states, input);
      if (!verify(states)) return;
      const ack = await this.rpc(session, {id:String(++this.sequence),op:"install",verified:id}, until);
      if (ack.installed !== true) throw new Error("Invalid install response");
      return states;
    });
  }

  private rpc(session: EngineSession, body: { id: string; op: string; [key: string]: unknown }, until: number) {
    return this.send(session, ["rules "+JSON.stringify(body)], line => {
      if (!line.startsWith("rules: ")) return;
      const reply = JSON.parse(line.slice(7));
      if (reply.id !== body.id) throw new Error("Unexpected request ID");
      return reply as Record<string, unknown>;
    }, this.timeLeft(until));
  }

  async search(choice: boolean, deadline?: number) {
    const session = this.session;
    assert(session);
    const search: SearchRequest = { stopRequested: false };
    session.searches.add(search);
    try {
      return await this.enqueue(session, async () => {
        const remaining = deadline === undefined ? undefined : Math.floor(deadline - this.now());
        if (remaining !== undefined && remaining < 1) return;
        const go = searchCommand(session.options, this.clocks, remaining);
        return this.send<BestChoice | BestMove>(session, [go], line => {
          if (!line.startsWith("best")) return;
          const result = choice ? parseBestChoice(line) : parseBestMove(line);
          if (!result) throw new Error("Unexpected search result");
          return result;
        }, 0, search);
      });
    } catch (e) {
      this.disconnect(session);
      session.controller.signal.throwIfAborted();
      throw new Unavailable("Search failed", {cause:e});
    } finally {
      session.searches.delete(search);
    }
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

  measureSearch(position: string, moveTimeMs: number) {
    const session = this.session;
    assert(session);
    return this.bounded(session, async (until) => {
      let sample: { nodes: number; milliseconds: number } | undefined;
      return this.send(session, [positionCommand(position), `go movetime ${moveTimeMs}`], line => {
        const stats = /^info string completed \d+ nodes (\d+) ms (\d+)$/.exec(line);
        if (stats) {
          const [nodes, milliseconds] = [Number(stats[1]), Number(stats[2])];
          if (Number.isSafeInteger(nodes) && nodes > 0 && Number.isSafeInteger(milliseconds) && milliseconds > 0) {
            sample = { nodes, milliseconds };
          }
        }
        const move = readBestMove(line);
        if (move === undefined) return;
        if (!move || !sample) throw new Error("Missing search statistics");
        return sample;
      }, this.timeLeft(until));
    });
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
          search.stopTimer = setTimeout(() => search.expire?.(), this.limit);
          this.postCommand(search.worker, "stop");
        } catch (error) {
          clearTimeout(search.stopTimer);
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
    const setPosition = positionCommand(position);
    const run = (until: number) => this.send(session,
      [setPosition, typeof command === "string" ? command : command(session.options)],
      readReply, search ? 0 : this.timeLeft(until), search);
    if (!search) return this.bounded(session, run, true);
    return this.enqueue(session, async () => {
      if (!session.connection) await this.connect(session, this.now()+this.limit);
      return run(0);
    });
  }

  private timeLeft(until: number) {
    const remaining = until - this.now();
    if (remaining <= 0) throw new EngineTimeout();
    return remaining;
  }

  private bounded<T>(session: EngineSession, operation: (until: number) => Promise<T>, legacy = false) {
    const deadline = this.now()+2*this.limit;
    const waiting = new AbortController();
    const timer = setTimeout(() => waiting.abort(new Unavailable("Queue timed out")), 2*this.limit);
    const result = this.enqueue(session, async () => {
      clearTimeout(timer);
      for (let attempt = 0; attempt < 2; attempt++) {
        waiting.signal.throwIfAborted();
        const until = Math.min(deadline, this.now()+this.limit);
        try {
          this.timeLeft(until);
          if (!session.connection) await this.connect(session, until);
          const value = await operation(until);
          this.timeLeft(until);
          return value;
        } catch (error) {
          this.disconnect(session);
          session.controller.signal.throwIfAborted();
          if (legacy && !(error instanceof EngineTimeout)) throw error;
          if (attempt || this.now() >= deadline) throw new Unavailable("Engine unavailable", {cause:error});
        }
      }
      throw new Unavailable();
    });
    return waitUnlessAborted(result, waiting.signal).finally(() => clearTimeout(timer));
  }

  private async connect(session: EngineSession, until: number) {
    const { signal } = session.controller;
    const pending = new AbortController();
    const timer = setTimeout(() => pending.abort(new EngineTimeout()), this.timeLeft(until));
    try {
      signal.throwIfAborted();
      const worker = await waitUnlessAborted(this.createWorker(), AbortSignal.any([signal,pending.signal]), (lateWorker) => lateWorker.terminate());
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
        const threads = this.searchThreads(session.options);
        if (threads) {
          this.postCommand(worker, `setoption name Threads value ${threads}`);
        }
        await this.send(session, ["ucinewgame", "isready"], (line) =>
          line === "readyok" ? true : undefined, this.timeLeft(until)
        );
        return;
      } catch (error) {
        this.disconnect(session);
        throw error;
      }
    } finally {
      clearTimeout(timer);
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
      const score = checkScore(line);
      if (score) {
        this.scoreEvents.dispatchEvent(new CustomEvent("score", { detail: score }));
      } else {
        connection.receive?.(line);
      }
    }
  }

  private postCommand(worker: EngineTransport, command: string) {
    if (!command.startsWith("rules ")) console.log("request:", command);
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
          clearTimeout(search.stopTimer);
          session.searches.delete(search);
        }
      };
      const fail = (error: unknown) => {
        cleanup();
        reject(error);
      };
      const onAbort = () => fail(signal.reason);
      connection.receive = (line) => {
        try {
          if (line.startsWith("error ")) throw new Error(line);
          const value = readReply(line);
          if (value !== undefined) {
            cleanup();
            resolve(value);
          }
        } catch (e) { fail(e); }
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
          search.expire = () => fail(new EngineTimeout());
          if (search.stopRequested) {
            search.stopTimer = setTimeout(search.expire, this.limit);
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
