import assert from "node:assert/strict";
import { test } from "node:test";
import type { Key, Letter } from "chessgroundx/types";
import { Engine } from "../src/game/engine.ts";
import type { EngineTransport } from "../src/game/engine.ts";
import { DrawReason, Game, OpponentType, StateType, UndoMove, WinReason } from "../src/game/game.ts";
import type { GameState, Move } from "../src/game/game.ts";
import { parseState } from "../src/game/state.ts";
import { ScoreType, parseFen } from "../src/utils/chess.ts";
import { deferred, fen, human, pawn, queen, save, ScriptedEngine } from "./fixtures.ts";

const kings = { a1: "K", j7: "k" };
const start = fen({ ...kings, e2: "P", e9: "p", f2: "P", f9: "p" });
const afterWhite = fen({ ...kings, e3: "P", e9: "p", f2: "P", f9: "p" }, "black");
const afterBlack = fen({ ...kings, e3: "P", e8: "p", f2: "P", f9: "p" });
const afterWhiteAgain = fen({ ...kings, e3: "P", e8: "p", f3: "P", f9: "p" }, "black");
const afterBlackAgain = fen({ ...kings, e3: "P", e8: "p", f3: "P", f8: "p" });
const sequence: [string, Key, Key, string][] = [
  [start, "e2", "e3", afterWhite],
  [afterWhite, "e9", "e8", afterBlack],
  [afterBlack, "f2", "f3", afterWhiteAgain],
  [afterWhiteAgain, "f9", "f8", afterBlackAgain],
  [afterBlackAgain, "e3", "e4", fen({ ...kings, e4: "P", e8: "p", f3: "P", f8: "p" }, "black")],
];

function setup(options: Partial<ConstructorParameters<typeof Game>[0]> = {}) {
  const engine = new ScriptedEngine();
  const game = new Game({
    createEngine: () => engine,
    choosePromotion: async () => { throw new Error("Unexpected pawn promotion"); },
    confirmPrincessPromotion: async () => { throw new Error("Unexpected coronation"); },
    ...options,
  });
  for (const [index, [before, from, to, after]] of sequence.entries()) {
    engine.legal.set(before, { destinations: { [from]: [to] }, promotions: {} });
    engine.replies.set(`${before} moves ${from}${to}`, after);
    if (index > 0) {
      const [previous, prevFrom, prevTo] = sequence[index - 1];
      engine.replies.set(`${previous} moves ${prevFrom}${prevTo} ${from}${to}`, after);
    }
  }
  return { game, engine };
}

function history(count: number): Move[] {
  return sequence.slice(0, count).map(([, from, to, position], index) => {
    const color = index % 2 === 0 ? "white" : "black";
    return { from, to, color, piece: { ...pawn, color }, check: false, mate: false, fen: position };
  });
}

test("starts a local game and accepts only legal input from the current position", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  let updates = 0;
  const unsubscribe = game.subscribe(() => updates++);
  await game.newGame({ ...human, fen: start, depth: 31, plyTime: 7, plyIncrement: 1.5 });
  assert.deepEqual(engine.options, [{ depth: undefined, moveTime: 7, increment: 1.5 }]);
  assert.equal(game.bottomColor, "white");
  assert.equal(game.turnColor, "white");
  assert.equal(game.clocks.used, false);
  assert.equal(await game.move("f2", "f3"), false);
  assert.deepEqual(engine.fenRequests, [start]);
  assert.equal(await game.move("e2", "e3"), true);
  assert.equal(game.turnColor, "black");
  assert.equal(game.fen?.to, afterWhite);
  assert.deepEqual(game.moves, history(1).map((move) => ({
    ...move, captured: undefined, coronationPosition: undefined,
  })));
  assert.equal(engine.searches.length, 0);
  assert.ok(updates > 0);
  unsubscribe();
  const previous = updates;
  await game.move("e9", "e8");
  assert.equal(updates, previous);
});

test("computer opens for a player on black, publishes scores and stops a search on request", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const requested = deferred<void>();
  const answer = deferred<{ from: "e2"; to: "e3" }>();
  engine.search = () => { requested.resolve(); return answer.promise; };
  const opening = game.newGame({ ...human, fen: start, opponent: OpponentType.Computer, myColor: "black" });
  await requested.promise;
  assert.equal(game.bottomColor, "black");
  assert.equal(game.topColor, "white");
  assert.equal(game.isThinking, true);
  assert.equal(await game.move("e2", "e3"), false);
  game.stopThinking();
  assert.equal(engine.stops, 1);
  engine.emitScore({ type: ScoreType.Chances, value: 12 });
  answer.resolve({ from: "e2", to: "e3" });
  await opening;
  assert.equal(game.isThinking, false);
  assert.equal(game.canMove, true);
  assert.equal(game.moves.length, 1);
  assert.deepEqual(game.gameScore, { type: ScoreType.Chances, value: 12 });

  engine.search = () => {
    engine.emitScore({ type: ScoreType.Chances, value: 12 });
    return { from: "e9", to: "e8" };
  };
  await game.getHint();
  assert.deepEqual(game.gameScore, { type: ScoreType.Chances, value: -12 });
});

test("Auto plays both sides to completion with no player input", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const opening = deferred<{ from: "e2"; to: "e3" }>();
  const requested = deferred<void>();
  engine.search = () => {
    if (engine.searches.length === 1) {
      requested.resolve();
      return opening.promise;
    }
    engine.emitScore({ type: ScoreType.Chances, value: 12 });
    return { from: "e9", to: "e8" };
  };
  engine.legal.set(afterBlack, { destinations: {}, promotions: {}, mate: true });
  const playing = game.newGame({ ...human, fen: start, opponent: OpponentType.Auto });
  await requested.promise;
  assert.equal(game.isAuto, true);
  assert.equal(game.canMove, false);
  assert.equal(await game.chooseSquare("e3"), "ignored");
  assert.equal(await game.move("e2", "e3"), false);
  assert.equal(await game.getHint(), undefined);
  game.resign();
  assert.equal(game.isPlaying, true);

  opening.resolve({ from: "e2", to: "e3" });
  await playing;
  assert.deepEqual(engine.searches, [start, `${start} moves e2e3`]);
  assert.deepEqual(game.moves.map((move) => move.color), ["white", "black"]);
  assert.deepEqual(game.state, { state: StateType.Win, side: "black", reason: WinReason.Mate });
  assert.equal(engine.quits, 1);
  assert.deepEqual(game.gameScore, { type: ScoreType.Chances, value: -12 });
  assert.equal(game.canUndo(0), true);
  assert.equal(game.serialize().config.opponent, "Auto");
});

test("an unfinished Auto game reloads and resumes a pending coronation for White", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const before = fen({ ...kings, b2: "Q", b8: "r", c2: "S" }, "black", "- S - 0 1");
  const captured = fen({ ...kings, b2: "r", c2: "S" }, "white", "- S - 0 2");
  const promoted = fen({ ...kings, b2: "r", c3: "Q" }, "black");
  const position = `${before} moves b8b2`;
  const move: Move = {
    from: "b8", to: "b2", color: "black",
    piece: { color: "black", role: "r-piece" },
    captured: { ...queen, color: "white" },
    fen: captured, check: false, mate: false, coronationPosition: position,
  };
  engine.replies.set(position, captured);
  engine.replies.set(`${position} Qc2c3`, promoted);
  engine.legal.set(position, { destinations: { c2: ["c3"] }, promotions: {} });
  engine.search = () => ({ from: "c2", to: "c3", coronation: "Q" });
  const state = parseState(JSON.stringify(save(before, { opponent: OpponentType.Auto }, [move])));
  assert.ok(state);

  await game.restoreGame(state);
  assert.deepEqual(engine.searches, [position]);
  assert.equal(game.moves[1].piece.role, "q-piece");
  assert.equal(game.fen?.to, promoted);
  assert.deepEqual(game.state, { state: StateType.Draw, reason: DrawReason.Stalemate });
});

test("a timed Auto game runs the opening clock and discards a move after timeout", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const { game, engine } = setup({ now: Date.now });
  t.after(() => game.dispose());
  const requested = deferred<void>();
  const answer = deferred<{ from: "e2"; to: "e3" }>();
  engine.search = () => { requested.resolve(); return answer.promise; };
  const playing = game.newGame({
    ...human, fen: start, opponent: OpponentType.Auto, totalTime: 1,
  });
  await requested.promise;
  assert.equal(game.clocks.white.isActive, true);
  assert.equal(game.clocks.black.isActive, false);
  t.mock.timers.tick(1000);
  assert.equal(engine.quits, 1);
  answer.resolve({ from: "e2", to: "e3" });
  await playing;
  assert.deepEqual(game.state, { state: StateType.Win, side: "black", reason: WinReason.Timeout });
  assert.equal(game.moves.length, 0);
  assert.deepEqual(engine.searches, [start]);
});

for (const reason of [WinReason.Timeout, WinReason.Resign]) {
  test(`${reason} releases history review when a search never replies`, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setInterval"] });
    t.mock.method(console, "log", () => {});
    t.mock.method(console, "error", () => {});
    const requested = deferred<void>();
    let receive: ((line: string) => void) | undefined;
    let terminated = false;
    const worker: EngineTransport = {
      postMessage(command) {
        if (command.startsWith("rules ")) {
          const req=JSON.parse(command.slice(6));
          const states=[req.position?.fen,...(req.actions??[]).map((a:string)=>a==="e2e3"?afterWhite:afterBlack)]
            .map((fen,i)=>({fen,turn:fen?.includes(" b ")?"black":"white",checkers:[],legal:["e3e4"],
              halfMoves:0,pending:null,result:null,record:i?{action:req.actions[i-1]}:null}));
          receive?.("rules: "+JSON.stringify({id:req.id,states,installed:true}));
        }
        if (command === "isready") receive?.("readyok");
        if (command === "fen") receive?.(`fen: ${afterBlack}`);
        if (command === "valid_moves") receive?.("valid_moves: e3e4");
        if (command.startsWith("go ")) requested.resolve();
        if (command === "stop") throw new Error("stop delivery failed");
      },
      addMessageListener(listener) { receive = listener; },
      removeMessageListener() { receive = undefined; },
      terminate() { terminated = true; },
    };
    const { game } = setup({ createEngine: (clocks) => new Engine(clocks, async () => worker), now: Date.now });
    t.after(() => game.dispose());
    const timesOut = reason === WinReason.Timeout;
    const state = save(start, {
      opponent: timesOut ? OpponentType.Auto : OpponentType.Computer,
      myColor: "black",
      totalTime: 1,
    }, history(2));
    const playing = game.restoreGame(state);
    await requested.promise;

    if (timesOut) {
      t.mock.timers.tick(1000);
    } else {
      game.resign();
    }
    const result = { state: StateType.Win, side: timesOut ? "black" : "white", reason };
    assert.deepEqual(game.serialize().state, result);
    assert.equal(terminated, true);
    assert.equal(game.clocks.white.isActive, false);
    assert.equal(game.clocks.black.isActive, false);

    await playing;
    assert.equal(game.isThinking, false);
    assert.equal(game.canUndo(0), true);
    await game.undoMove(0);
    assert.equal(game.currentMove, 0);
    assert.equal(game.fen?.to, "55/4pp4/55/9k/55/55/55/4P5/5P4/K9 b - - - 0 1");
    assert.equal(game.moves.length, 2);
    assert.deepEqual(game.state, result);
  });
}

test("keyboard input resolves single and ambiguous targets and clears invalid source choices", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  engine.legal.set(start, { destinations: { e2: ["e3"], f2: ["e3"] }, promotions: {} });
  await game.newGame({ ...human, fen: start });
  assert.equal(await game.chooseSquare("a:"), "invalid");
  assert.equal(await game.chooseSquare("e3"), "choose-source");
  assert.deepEqual(game.moveChoices, { sources: ["e2", "f2"], target: "e3" });
  assert.equal(await game.chooseSquare("j1"), "invalid");
  assert.equal(game.moveChoices, undefined);
  assert.equal(await game.chooseSquare("e3"), "choose-source");
  assert.equal(await game.chooseSquare("e2"), "moved");
  assert.equal(await game.chooseSquare("e8"), "moved");
  assert.equal(game.moves.length, 2);
});

test("hint replays the latest move, clears after a move and releases input on failure", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  await game.newGame({ ...human, fen: start });
  engine.search = () => { throw new Error("offline"); };
  await assert.rejects(game.getHint(), /offline/);
  assert.equal(game.isThinking, false);
  assert.equal(game.canMove, true);
  engine.search = () => ({ from: "e2", to: "e3" });
  assert.deepEqual(await game.getHint(), { from: "e2", to: "e3" });
  assert.deepEqual(game.hint, { from: "e2", to: "e3" });
  assert.deepEqual(engine.searches, [start, start]);
  await game.move("e2", "e3");
  assert.equal(game.hint, undefined);
  engine.search = () => ({ from: "e9", to: "e8" });
  assert.deepEqual(await game.getHint(), { from: "e9", to: "e8" });
  assert.equal(engine.searches.at(-1), `${start} moves e2e3`);
});

test("hint replays the latest pawn move when the halfmove clock is zero", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  await game.restoreGame(save(start, {}, history(4)));
  engine.search = () => undefined;
  await game.getHint();
  await game.undoLastMove();
  await game.getHint();
  assert.deepEqual(engine.searches, [`${afterWhiteAgain} moves f9f8`, `${afterWhite} moves e9e8`]);
});

test("restored and undone positions use the whole repetition window for hints", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const initial = fen({ ...kings, b1: "N", "b:": "n", e9: "p" });
  const quietOpening = fen({ ...kings, b1: "N", c8: "n", e9: "p" }, "black", "- - - 3 2");
  const reset = fen({ ...kings, b1: "N", c8: "n", e8: "p" }, "white", "- - - 0 3");
  const plies: [Key, Key, string][] = [
    ["b1", "c3", fen({ ...kings, c3: "N", "b:": "n", e9: "p" }, "black", "- - - 1 1")],
    ["b:", "c8", fen({ ...kings, c3: "N", c8: "n", e9: "p" }, "white", "- - - 2 2")],
    ["c3", "b1", quietOpening],
    ["e9", "e8", reset],
    ["b1", "c3", fen({ ...kings, c3: "N", c8: "n", e8: "p" }, "black", "- - - 1 3")],
    ["c8", "b:", fen({ ...kings, c3: "N", "b:": "n", e8: "p" }, "white", "- - - 2 4")],
    ["c3", "b1", fen({ ...kings, b1: "N", "b:": "n", e8: "p" }, "black", "- - - 3 4")],
    ["b:", "c8", fen({ ...kings, b1: "N", c8: "n", e8: "p" }, "white", "- - - 4 5")],
  ];
  const moves = plies.map(([from, to, fen], index): Move => {
    const color = index % 2 === 0 ? "white" : "black";
    return {
      from, to, color, fen, check: false, mate: false,
      piece: { color, role: index === 3 ? "p-piece" : "n-piece" },
    };
  });
  const opening = `${initial} moves b1c3 b:c8 c3b1`;
  const window = `${reset} moves b1c3 c8b: c3b1 b:c8`;
  const afterUndo = `${reset} moves b1c3 c8b:`;
  engine.replies.set(opening, quietOpening);
  engine.replies.set(window, moves[7].fen);
  engine.replies.set(afterUndo, moves[5].fen);
  engine.search = () => undefined;

  await game.restoreGame(save(initial, {}, moves.slice(0, 3)));
  await game.getHint();
  game.resign();
  await game.restoreGame(save(initial, {}, moves));
  await game.getHint();
  await game.undoLastMove();
  await game.getHint();
  assert.deepEqual(engine.searches, [opening, window, afterUndo]);

  // A save with inconsistent older history can still give a hint for its current board.
  const latestOnly = `${moves[4].fen} moves c8b:`;
  engine.replies.set(afterUndo, reset);
  engine.replies.set(latestOnly, moves[5].fen);
  game.resign();
  await game.restoreGame(save(initial, {}, moves.slice(0, 6)));
  await game.getHint();
  assert.equal(engine.searches.at(-1), latestOnly);
});

test("moves and computer searches share a repetition window that resets after a pawn move", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const initial = fen({ ...kings, b1: "N", "b:": "n", e9: "p" });
  const afterFirst = fen({ ...kings, c3: "N", "b:": "n", e9: "p" }, "black", "- - - 1 1");
  const afterSecond = fen({ ...kings, c3: "N", c8: "n", e9: "p" }, "white", "- - - 2 2");
  const afterThird = fen({ ...kings, b1: "N", c8: "n", e9: "p" }, "black", "- - - 3 2");
  const afterPawn = fen({ ...kings, b1: "N", c8: "n", e8: "p" }, "white", "- - - 0 3");
  const afterReset = fen({ ...kings, c3: "N", c8: "n", e8: "p" }, "black", "- - - 1 3");
  const first = `${initial} moves b1c3`;
  const second = `${first} b:c8`;
  const third = `${second} c3b1`;
  const pawn = `${afterThird} moves e9e8`;
  const reset = `${afterPawn} moves b1c3`;
  engine.replies.set(first, afterFirst);
  engine.replies.set(second, afterSecond);
  engine.replies.set(third, afterThird);
  engine.replies.set(`${third} e9e8`, afterPawn);
  engine.replies.set(pawn, afterPawn);
  engine.replies.set(`${pawn} b1c3`, afterReset);
  engine.replies.set(reset, afterReset);
  engine.legal.set(initial, { destinations: { b1: ["c3"] }, promotions: {} });
  engine.legal.set(afterFirst, { destinations: { "b:": ["c8"] }, promotions: {} });
  engine.legal.set(afterSecond, { destinations: { c3: ["b1"] }, promotions: {} });
  engine.legal.set(afterThird, { destinations: { e9: ["e8"] }, promotions: {} });
  engine.legal.set(afterPawn, { destinations: { b1: ["c3"] }, promotions: {} });
  engine.legal.set(afterReset, { destinations: { c8: ["b:"] }, promotions: {} });
  const replies = [{ from: "b:", to: "c8" }, { from: "e9", to: "e8" }] as const;
  engine.search = () => replies[engine.searches.length - 1];

  await game.newGame({ ...human, opponent: OpponentType.Computer, fen: initial });
  assert.equal(await game.move("b1", "c3"), true);
  assert.equal(await game.move("c3", "b1"), true);
  assert.equal(await game.move("b1", "c3"), true);
  assert.deepEqual(engine.fenRequests, [initial, first, second, third, `${third} e9e8`, `${pawn} b1c3`]);
  assert.deepEqual(engine.checkerRequests, [first, second, third, pawn, reset]);
  assert.deepEqual(engine.legalRequests, [initial, first, second, third, pawn, reset]);
  assert.deepEqual(engine.searches, [first, third, reset]);
});

test("deferred pawn choice is serialized with the move and blocks other actions", async (t) => {
  const choice = deferred<Letter>();
  const { game, engine } = setup({
    choosePromotion: (color, choices) => {
      assert.equal(color, "white");
      assert.deepEqual(choices, ["n", "q"]);
      return choice.promise;
    },
  });
  t.after(() => game.dispose());
  const before = fen({ ...kings, b9: "P" });
  const after = fen({ ...kings, "b:": "N" }, "black");
  engine.legal.set(before, { destinations: { b9: ["b:"] }, promotions: { "b9b:": ["n", "q"] } });
  engine.replies.set(`${before} moves b9b:n`, after);
  engine.legal.set(after, { destinations: { j7: ["j8"] }, promotions: {} });
  await game.newGame({ ...human, fen: before });
  const moving = game.move("b9", "b:");
  assert.equal(await game.move("b9", "b:"), false);
  assert.equal(await game.chooseSquare("b:"), "ignored");
  assert.equal(game.fen?.to, before);
  assert.equal(game.serialize().moves.length, 0);
  choice.resolve("n");
  assert.equal(await moving, true);
  assert.equal(game.moves[0].piece.role, "n-piece");
  assert.equal(game.moves[0].to, "b:");
  engine.search = () => undefined;
  await game.getHint();
  assert.deepEqual(engine.searches, [`${before} moves b9b:n`]);
});

for (const accept of [true, false]) {
  test(`human coronation ${accept ? "replaces the princess" : "can be declined"}`, async (t) => {
    let prompted = 0;
    const { game, engine } = setup({ confirmPrincessPromotion: async () => { prompted++; return accept; } });
    t.after(() => game.dispose());
    const before = fen({ ...kings, b2: "R", b8: "q", c8: "s" }, "white", "- s - 0 1");
    const after = fen({ ...kings, b8: "R", c8: "s" }, "black", "- s - 0 1");
    engine.legal.set(before, { destinations: { b2: ["b8"] }, promotions: {} });
    engine.replies.set(`${before} moves b2b8`, after);
    await game.newGame({ ...human, fen: before });
    await game.move("b2", "b8");
    assert.equal(prompted, 1);
    assert.equal(game.fen?.princess.black, false);
    assert.equal(game.fen?.pieces.includes("q~"), accept);
    assert.deepEqual(game.moves[0].captured, queen);
    assert.equal(game.moves[0].fen, game.fen?.to);

    // The next hint should search the human's decision, even after loading the game.
    const state = game.serialize();
    state.state = { state: StateType.Playing };
    engine.legal.set(state.moves[0].fen, { destinations: { j7: ["j8"] }, promotions: {} });
    await game.restoreGame(state);
    engine.search = () => undefined;
    await game.getHint();
    assert.deepEqual(engine.searches, [state.moves[0].fen]);
  });
}

test("capturing the princess removes the right without asking for coronation", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const before = fen({ ...kings, b2: "R", b8: "s" }, "white", "- s - 0 1");
  const after = fen({ ...kings, b8: "R" }, "black", "- s - 0 1");
  engine.legal.set(before, { destinations: { b2: ["b8"] }, promotions: {} });
  engine.replies.set(`${before} moves b2b8`, after);
  await game.newGame({ ...human, fen: before });
  await game.move("b2", "b8");
  assert.equal(game.fen?.princess.black, false);
  assert.equal(game.moves[0].captured?.role, "s-piece");
});

test("coronation preserves command history for the computer's next search and reply", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const before = fen({ ...kings, b2: "R", b8: "q", c8: "s" }, "white", "- s - 0 1");
  const capture = fen({ ...kings, b8: "R", c8: "s" }, "black", "- s - 0 1");
  const promoted = fen({ ...kings, b8: "R", c7: "q" }, "white", "- - - 1 2");
  const position = `${before} moves b2b8`;
  engine.legal.set(before, { destinations: { b2: ["b8"] }, promotions: {} });
  engine.legal.set(position, { destinations: { c8: ["c7"] }, promotions: {} });
  engine.legal.set(promoted, { destinations: { b8: ["b7"] }, promotions: {} });
  engine.replies.set(position, capture);
  engine.replies.set(`${position} Qc8c7`, promoted);
  engine.search = () => ({ from: "c8", to: "c7", coronation: "Q" });
  await game.newGame({ ...human, opponent: OpponentType.Computer, fen: before });
  assert.equal(await game.move("b2", "b8"), true);
  assert.deepEqual(engine.searches, [position]);
  assert.deepEqual(engine.fenRequests, [before, position, `${position} Qc8c7`]);
  assert.deepEqual(engine.checkerRequests, [position, promoted]);
  assert.equal(game.moves[0].coronationPosition, position);
  assert.equal(game.moves[1].piece.role, "q-piece");
  engine.search = () => undefined;
  await game.getHint();
  assert.deepEqual(engine.searches, [position, promoted]);
});

test("declining computer coronation starts a new repetition window in play and after restore", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const before = fen({ ...kings, b2: "R", b8: "q", c8: "s" }, "white", "- s - 0 1");
  const captured = fen({ ...kings, b8: "R", c8: "s" }, "black", "- s - 0 1");
  const declined = fen({ a1: "K", j6: "k", b8: "R", c8: "s" }, "white", "- - - 1 2");
  const whiteMove = fen({ a1: "K", j6: "k", b9: "R", c8: "s" }, "black", "- - - 2 2");
  const blackMove = fen({ ...kings, b9: "R", c8: "s" }, "white", "- - - 3 3");
  const repeated = fen({ ...kings, b8: "R", c8: "s" }, "black", "- - - 4 3");
  const capture = `${before} moves b2b8`;
  const afterWhiteMove = `${declined} moves b8b9`;
  const afterBlackMove = `${afterWhiteMove} j6j7`;
  const afterCycle = `${afterBlackMove} b9b8`;
  engine.replies.set(capture, captured);
  engine.replies.set(`${capture} j7j6`, declined);
  engine.replies.set(afterWhiteMove, whiteMove);
  engine.replies.set(afterBlackMove, blackMove);
  engine.replies.set(afterCycle, repeated);
  engine.legal.set(before, { destinations: { b2: ["b8"] }, promotions: {} });
  engine.legal.set(captured, { destinations: { j7: ["j6"] }, promotions: {} });
  engine.legal.set(declined, { destinations: { b8: ["b9"] }, promotions: {} });
  engine.legal.set(whiteMove, { destinations: { j6: ["j7"] }, promotions: {} });
  engine.legal.set(blackMove, { destinations: { b9: ["b8"] }, promotions: {} });
  engine.legal.set(repeated, { destinations: { j7: ["j6"] }, promotions: {} });

  engine.search = () => ({ from: "j7", to: "j6" });
  await game.newGame({ ...human, opponent: OpponentType.Computer, fen: before });
  assert.equal(await game.move("b2", "b8"), true);
  assert.deepEqual(engine.searches, [capture]);
  assert.equal(engine.fenRequests.at(-1), `${capture} j7j6`);
  const afterReply = game.serialize();
  engine.search = () => undefined;
  await game.getHint();
  assert.equal(engine.searches.at(-1), declined);

  engine.search = () => ({ from: "j6", to: "j7" });
  assert.equal(await game.move("b8", "b9"), true);
  engine.search = () => undefined;
  assert.equal(await game.move("b9", "b8"), true);
  assert.equal(game.fen?.to, repeated);
  assert.deepEqual(engine.searches, [capture, declined, afterWhiteMove, afterCycle]);

  const afterQuietMoves = game.serialize();
  await game.restoreGame({ ...afterQuietMoves, state: { state: StateType.Playing } });
  assert.deepEqual(engine.searches.slice(4), [afterCycle]);
  await game.restoreGame(afterReply);
  await game.getHint();
  assert.deepEqual(engine.searches.slice(4), [afterCycle, declined]);
});

for (const legacy of [true, false]) {
  test(`restores a pending coronation from ${legacy ? "legacy promotion history" : "the saved command"}`, async (t) => {
    const { game, engine } = setup();
    t.after(() => game.dispose());
    const before = fen({ ...kings, b9: "P", "a:": "q", c8: "s" }, "white", "- s - 0 1");
    const captured = fen({ ...kings, "a:": "N", c8: "s" }, "black", "- s - 0 1");
    const promoted = fen({ ...kings, "a:": "N", c7: "q" });
    const position = `${before} moves b9a:n`;
    const move: Move = {
      from: "b9", to: "a:", color: "white", captured: queen, piece: { ...pawn, role: "n-piece" },
      fen: captured, check: false, mate: false, coronationPosition: legacy ? undefined : position,
    };
    engine.replies.set(position, captured);
    engine.replies.set(`${position} Qc8c7`, promoted);
    engine.legal.set(position, { destinations: { c8: ["c7"] }, promotions: {} });
    engine.legal.set(promoted, { destinations: { a1: ["a2"] }, promotions: {} });
    engine.search = () => ({ from: "c8", to: "c7", coronation: "Q" });
    const state = save(before, { opponent: OpponentType.Computer }, [move]);
    await game.restoreGame(state);
    assert.deepEqual(engine.searches, [position]);
    assert.equal(game.moves.length, 2);
    assert.equal(state.moves.length, 1);
    assert.equal(game.fen?.to, promoted);
  });
}

test("en passant captures the pawn from the end of its advance, not from the destination", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const before = fen({ ...kings, d5: "P", e5: "p" }, "white", "- - e8e5 0 1");
  const after = fen({ ...kings, e6: "P" }, "black");
  engine.legal.set(before, { destinations: { d5: ["e6"] }, promotions: {} });
  engine.replies.set(`${before} moves d5e6`, after);
  await game.newGame({ ...human, fen: before });
  await game.move("d5", "e6");
  assert.deepEqual(game.moves[0].captured, { ...pawn, color: "black" });
});

test("castling does not report the friendly rook as captured or as the moving piece", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const before = fen({ e1: "K", j1: "R", j7: "k" }, "white", "K - - 0 1");
  const after = fen({ h1: "K", g1: "R", j7: "k" }, "black");
  engine.legal.set(before, { destinations: { e1: ["j1"] }, promotions: {} });
  engine.replies.set(`${before} moves e1j1`, after);
  await game.newGame({ ...human, fen: before });
  await game.move("e1", "j1");
  assert.equal(game.moves[0].captured, undefined);
  assert.equal(game.moves[0].piece.role, "k-piece");
});

test("rebasing and restoring a Royal 960 save preserve the eligible rook", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const castle = { e1: "K", h1: "R", "a:": "k" };
  const before = fen({ ...castle, i2: "b", j2: "R" }, "white", "K - - 0 1");
  const twoRooks = { ...castle, i2: "b", j1: "R" };
  const afterRookMove = fen(twoRooks, "black", "H - - 1 1");
  const legacyFen = fen(twoRooks, "black", "K - - 1 1");
  const afterCapture = fen({ ...castle, j1: "b" }, "white", "K - - 0 2");
  const afterCastle = fen({ h1: "K", g1: "R", j1: "b", "a:": "k" }, "black", "- - - 1 2");
  const rookMove = `${before} moves j2j1`;
  const rebased = `${afterRookMove} moves i2j1`;
  engine.replies.set(rookMove, afterRookMove);
  engine.replies.set(`${rookMove} i2j1`, afterCapture);
  engine.replies.set(rebased, afterCapture);
  engine.replies.set(`${rebased} e1h1`, afterCastle);
  engine.legal.set(before, { destinations: { j2: ["j1"] }, promotions: {} });
  engine.legal.set(afterRookMove, { destinations: { i2: ["j1"] }, promotions: {} });
  engine.legal.set(afterCapture, { destinations: { e1: ["h1"] }, promotions: {} });

  await game.newGame({ ...human, fen: before });
  assert.equal(await game.move("j2", "j1"), true);
  const saved = game.serialize();
  assert.equal(saved.moves[0].fen, afterRookMove);

  const captureExtraRook = async () => {
    assert.equal(await game.move("i2", "j1"), true);
    assert.equal(engine.legalRequests.at(-1), rebased);
    assert.deepEqual(game.destinations?.e1, ["h1"]);
  };
  await captureExtraRook();
  const legacy = { ...saved, moves: [{ ...saved.moves[0], fen: legacyFen }] };
  for (const saveToRestore of [saved, legacy]) {
    game.resign();
    await game.restoreGame(saveToRestore);
    assert.equal(game.fen?.to, afterRookMove);
    assert.equal(engine.legalRequests.at(-1), rookMove);
    await captureExtraRook();
  }

  const savedAfterCapture = game.serialize();
  game.resign();
  await game.restoreGame({ ...savedAfterCapture, moves: [legacy.moves[0], savedAfterCapture.moves[1]] });
  assert.equal(engine.legalRequests.at(-1), rebased);
  assert.equal(await game.move("e1", "h1"), true);
  assert.equal(game.fen?.to, afterCastle);
});

test("the engine rejecting a legal input pauses the game without recording a move", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  engine.replies.set(`${start} moves e2e3`, start);
  await game.newGame({ ...human, fen: start });
  assert.equal(await game.move("e2", "e3"), false);
  assert.deepEqual(game.state, { state: StateType.Paused });
  assert.equal(game.fen?.to, start);
  assert.equal(game.moves.length, 0);
});

test("a failed position inspection leaves the move and its clock increment available for retry", async (t) => {
  const { game, engine } = setup({ now: () => 0 });
  t.after(() => game.dispose());
  await game.restoreGame(save(start, { totalTime: 10, plyIncrement: 2 }));
  const before = game.serialize();
  const position = game.fen;
  const validMoves = t.mock.method(engine, "validMoves", async () => {
    throw new Error("legal moves unavailable");
  });

  await assert.rejects(game.move("e2", "e3"), /legal moves unavailable/);
  assert.deepEqual(game.serialize(), before);
  assert.equal(game.fen, position);
  assert.equal(game.canMove, true);
  assert.equal(game.clocks.white.isActive, true);

  validMoves.mock.restore();
  assert.equal(await game.move("e2", "e3"), true);
  assert.equal(game.moves.length, 1);
  assert.equal(game.fen?.to, afterWhite);
  assert.equal(game.clocks.white.remainingMs, 12000);
  assert.equal(game.clocks.black.isActive, true);
});

test("the computer reporting no move does not fabricate a reply", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  engine.search = () => undefined;
  await game.newGame({ ...human, fen: start, opponent: OpponentType.Computer, myColor: "black" });
  assert.deepEqual(game.state, { state: StateType.Paused });
  assert.equal(game.moves.length, 0);
  assert.equal(game.isThinking, false);
  assert.equal(game.fen?.to, start);
});

const endgames: [string, string, boolean, boolean, GameState][] = [
  ["fifty-move rule", "- - - 100 51", false, false, { state: StateType.Draw, reason: DrawReason.HalfMoves }],
  ["mate", "- - - 0 1", true, true, { state: StateType.Win, side: "white", reason: WinReason.Mate }],
  ["stalemate", "- - - 0 1", false, false, { state: StateType.Draw, reason: DrawReason.Stalemate }],
];

for (const [name, fields, check, mate, result] of endgames) {
  test(`${name} records the final move before publishing the result`, async (t) => {
    const { game, engine } = setup();
    t.after(() => game.dispose());
    const final = fen({ ...kings, e3: "P" }, "black", fields);
    engine.replies.set(`${start} moves e2e3`, final);
    if (check) {
      engine.checkersByPosition.set(final, ["e3"]);
    }
    if (mate) {
      engine.legal.set(final, { destinations: {}, promotions: {}, mate: true });
    }
    await game.newGame({ ...human, fen: start });
    const observations: number[] = [];
    game.subscribe(() => {
      if (!game.isPlaying) observations.push(game.moves.length);
    });
    await game.move("e2", "e3");
    assert.deepEqual(game.state, result);
    assert.equal(game.currentMove, 0);
    assert.ok(observations.length > 0 && observations.every((count) => count === 1));
    assert.equal(game.moves[0].check, check);
    assert.equal(game.moves[0].mate, mate);
    assert.equal(game.check, check ? "black" : undefined);
  });
}

const beforePinnedRookMate = "r1bsk1t1nr/ppppp11ppp/11n111p111/55/55/55/111p111111/11N1q11PP1/PP111RP11P/111111KBNR b kq s - 1 15";
const afterPinnedRookMate = "r1bs11t1nr/pppppk1ppp/11n111p111/55/55/55/111p111111/11N1q11PP1/PP111RP11P/111111KBNR w - s - 2 16";
const blackMate = { state: StateType.Win, side: "black", reason: WinReason.Mate };

test("Black wins without giving check when White's pinned rook cannot make the required capture", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  engine.legal.set(beforePinnedRookMate, { destinations: { "e:": ["f9"] }, promotions: {} });
  engine.replies.set(`${beforePinnedRookMate} moves e:f9`, afterPinnedRookMate);
  engine.legal.set(afterPinnedRookMate, { destinations: {}, promotions: {}, mate: true });

  await game.newGame({ ...human, fen: beforePinnedRookMate });
  assert.equal(await game.move("e:", "f9"), true);
  assert.deepEqual(game.state, blackMate);
  assert.equal(game.moves[0].mate, true);
  assert.equal(game.moves[0].check, false);
  assert.deepEqual(engine.legalRequests, [beforePinnedRookMate, `${beforePinnedRookMate} moves e:f9`]);
  await game.undoMove(0);
  assert.equal(game.check, undefined);
});

test("restoring a saved false stalemate corrects the result and final move", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  engine.replies.set(`${beforePinnedRookMate} moves e:f9`, afterPinnedRookMate);
  engine.legal.set(afterPinnedRookMate, { destinations: {}, promotions: {}, mate: true });
  const state = save(beforePinnedRookMate, {}, [{
    color: "black", from: "e:", to: "f9", piece: { color: "black", role: "k-piece" },
    fen: afterPinnedRookMate, check: false, mate: false,
  }]);
  state.state = { state: StateType.Draw, reason: DrawReason.Stalemate };

  await game.restoreGame(state);
  assert.deepEqual(game.state, blackMate);
  assert.equal(game.moves[0].mate, true);
  assert.equal(game.check, undefined);
  assert.equal(state.moves[0].mate, false);
});

for (const undo of [UndoMove.None, UndoMove.Single, UndoMove.Full]) {
  test(`${undo} undo policy and completed-game history navigation`, async (t) => {
    const { game, engine } = setup();
    t.after(() => game.dispose());
    await game.restoreGame(save(start, { undo }, history(4)));
    assert.equal(game.canUndo(1), false);
    assert.equal(game.canUndo(3), false);
    assert.equal(game.canUndoLastMove, undo !== UndoMove.None);
    await game.undoLastMove();
    const count = undo === UndoMove.None ? 4 : 2;
    assert.equal(game.moves.length, count);
    assert.equal(game.fen?.to, undo === UndoMove.None ? afterBlackAgain : afterBlack);
    assert.deepEqual(engine.fenRequests, undo === UndoMove.None
      ? [afterBlackAgain, `${afterWhiteAgain} moves f9f8`]
      : [afterBlackAgain, `${afterWhiteAgain} moves f9f8`, `${afterWhite} moves e9e8`]);
    game.resign();
    assert.deepEqual(game.state, { state: StateType.Win, side: "black", reason: WinReason.Resign });
    assert.equal(game.canUndo(0), true);
    await game.undoMove(0);
    assert.equal(game.currentMove, 0);
    assert.equal(game.moves.length, count);
    assert.equal(game.fen?.to, afterWhite);
  });
}

test("stopping during history review returns both the board and selection to the final move", async (t) => {
  const { game } = setup();
  t.after(() => game.dispose());
  const moves = history(2);
  moves[0].check = true;
  await game.restoreGame(save(start, {}, moves));
  game.resign();
  await game.undoMove(0);
  assert.equal(game.currentMove, 0);
  assert.equal(game.fen?.to, afterWhite);
  assert.equal(game.check, "black");

  game.stop();

  assert.deepEqual(game.state, { state: StateType.Paused });
  assert.equal(game.currentMove, 1);
  assert.equal(game.fen?.to, afterBlack);
  assert.equal(game.check, undefined);
  assert.equal(game.moves.length, 2);
});

test("full undo can go further back; single undo is restricted to the last own move", async (t) => {
  for (const undo of [UndoMove.Single, UndoMove.Full]) {
    const { game, engine } = setup();
    t.after(() => game.dispose());
    const afterFifth = sequence[4][3];
    const afterSixth = fen({ ...kings, e4: "P", e8: "p", f3: "P", f7: "p" });
    const six: Move[] = [...history(5), { ...history(4)[3], from: "f8", to: "f7", fen: afterSixth }];
    engine.replies.set(`${afterFifth} moves f8f7`, afterSixth);
    engine.legal.set(afterSixth, { destinations: { e4: ["e5"] }, promotions: {} });
    await game.restoreGame(save(start, { undo }, six));
    assert.equal(game.canUndo(4), true);
    assert.equal(game.canUndo(2), undo === UndoMove.Full);
  }
});

// Scores are from the side to move (the player offering the draw), so negative values favour the computer.
for (const [type, value, accepted] of [
  [ScoreType.Chances, 20, true],
  [ScoreType.Chances, -19, true],
  [ScoreType.Chances, -20, false],
  [ScoreType.Mate, 2, true],
  [ScoreType.Mate, -2, false],
] as const) {
  test(`draw offer with score ${type} ${value} is ${accepted ? "accepted" : "refused"}`, async (t) => {
    const { game, engine } = setup();
    t.after(() => game.dispose());
    await game.restoreGame(save(start, { opponent: OpponentType.Computer, myColor: "black", showAnalysis: false }, history(5)));
    assert.equal(await game.offerDraw(), false, "no score is available");
    engine.emitScore({ type: ScoreType.Chances, value: 0 });
    assert.equal(game.gameScore, undefined);
    assert.equal(game.canOfferDraw, true);
    engine.search = () => {
      engine.emitScore({ type, value });
      return { from: "a1", to: "a2" };
    };
    assert.equal(await game.offerDraw(), accepted);
    assert.deepEqual(engine.searches, [`${afterBlackAgain} moves e3e4`]);
    assert.deepEqual(game.state, accepted
      ? { state: StateType.Draw, reason: DrawReason.Agreement }
      : { state: StateType.Playing });
  });
}

test("clock expiry during a promotion cancels the decision and does not replace the result", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const choice = deferred<Letter>();
  let decisionSignal: AbortSignal | undefined;
  const { game, engine } = setup({
    now: Date.now,
    choosePromotion: (_, __, signal) => { decisionSignal = signal; return choice.promise; },
  });
  t.after(() => game.dispose());
  const position = fen({ ...kings, b9: "P" });
  engine.legal.set(position, { destinations: { b9: ["b:"] }, promotions: { "b9b:": ["q"] } });
  await game.restoreGame(save(position, { totalTime: 1 }));
  const moving = game.move("b9", "b:");
  t.mock.timers.tick(1000);
  assert.equal(decisionSignal?.aborted, true);
  choice.resolve("q");
  assert.equal(await moving, false);
  assert.deepEqual(game.state, { state: StateType.Win, side: "black", reason: WinReason.Timeout });
  assert.equal(game.moves.length, 0);
  assert.equal(game.clocks.white.remainingMs, 0);
  assert.equal(game.clocks.black.isActive, false);
  assert.deepEqual(engine.fenRequests, [position]);
});

test("successful moves increment only the mover and switch the active clock", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const { game } = setup({ now: Date.now });
  t.after(() => game.dispose());
  await game.restoreGame(save(start, { totalTime: 10, plyIncrement: 2 }));
  t.mock.timers.tick(1000);
  await game.move("e2", "e3");
  assert.equal(game.clocks.white.remainingMs, 11000);
  assert.equal(game.clocks.white.totalMs, 12000);
  assert.equal(game.clocks.white.isActive, false);
  assert.equal(game.clocks.black.isActive, true);
  t.mock.timers.tick(500);
  assert.equal(game.clocks.black.remainingMs, 9500);
  game.resign();
  assert.deepEqual(game.state, { state: StateType.Win, side: "white", reason: WinReason.Resign });
  assert.equal(game.clocks.black.isActive, false);
});

test("a timely move keeps its submission balance across slow validation", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const { game, engine } = setup({ now: Date.now });
  t.after(() => game.dispose());
  const answer = deferred<ReturnType<typeof parseFen>>();
  t.mock.method(engine, "fen", (position: string) => position === start
    ? Promise.resolve(parseFen(start))
    : answer.promise);
  const state = save(start, { totalTime: 5, plyIncrement: 10 });
  state.clocks.white.remaining = 100;
  await game.restoreGame(state);
  const moving = game.move("e2", "e3");
  t.mock.timers.tick(150);
  answer.resolve(parseFen(afterWhite));
  assert.equal(await moving, true);
  assert.equal(game.clocks.white.remainingMs, 10100);
  assert.equal(game.clocks.black.remainingMs, 5000);
  assert.equal(game.clocks.black.isActive, true);
  assert.equal(game.moves.length, 1);
});

test("computer timeout cancels its pending search and preserves the committed human move", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const { game, engine } = setup({ now: Date.now });
  t.after(() => game.dispose());
  const requested = deferred<void>();
  const answer = deferred<{ from: "e9"; to: "e8" }>();
  engine.search = () => { requested.resolve(); return answer.promise; };
  const state = save(start, { totalTime: 5, opponent: OpponentType.Computer });
  state.clocks.black.remaining = 250;
  await game.restoreGame(state);
  const moving = game.move("e2", "e3");
  await requested.promise;
  assert.equal(game.moves.length, 1);
  assert.equal(game.isThinking, true);
  t.mock.timers.tick(500);
  assert.equal(engine.quits, 1);
  answer.resolve({ from: "e9", to: "e8" });
  assert.equal(await moving, true);
  assert.equal(game.moves.length, 1);
  assert.equal(game.canUndo(0), true);
  assert.deepEqual(game.state, { state: StateType.Win, side: "white", reason: WinReason.Timeout });
});

test("a finished save round-trips without starting clocks or asking the computer to move", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
  const state = save(start, { opponent: OpponentType.Computer, totalTime: 100 }, history(1));
  state.state = { state: StateType.Win, side: "white", reason: WinReason.Timeout };
  state.clocks.black.remaining = 0;
  await game.restoreGame(state);
  assert.deepEqual(game.serialize(), state);
  assert.equal(game.hasWon, true);
  assert.equal(game.clocks.black.isActive, false);
  assert.equal(engine.searches.length, 0);
  assert.equal(engine.legalRequests.length, 0);
  assert.equal(engine.quits, 1);
  assert.notEqual(game.serialize().moves, state.moves);
});

test("disposal aborts startup and disconnects observers; late work cannot change the game", async () => {
  const { game, engine } = setup();
  const pending = deferred<void>();
  engine.startup = pending.promise;
  let observations = 0;
  game.subscribe(() => observations++);
  const starting = game.newGame({ ...human, fen: start });
  const beforeDispose = observations;
  game.dispose();
  pending.resolve();
  await starting;
  game.dispose();
  assert.equal(game.isPlaying, false);
  assert.equal(game.isReady, false);
  assert.equal(engine.fenRequests.length, 0);
  assert.equal(engine.scores.size, 0);
  assert.equal(engine.quits, 1);
  assert.equal(observations, beforeDispose);
});
