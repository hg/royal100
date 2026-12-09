import assert from "node:assert/strict";
import { test } from "node:test";
import type { Key, Letter } from "chessgroundx/types";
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
  for (const [before, from, to, after] of sequence) {
    engine.legal.set(before, { destinations: { [from]: [to] }, promotions: {} });
    engine.replies.set(`${before} moves ${from}${to}`, after);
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
  await game.newGame({ ...human, fen: start, depth: 31, plyTime: 7 });
  assert.deepEqual(engine.options, [{ depth: undefined, moveTime: 7 }]);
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
  assert.deepEqual(engine.searches, [start, afterWhite]);
  assert.deepEqual(game.moves.map((move) => move.color), ["white", "black"]);
  assert.deepEqual(game.state, { state: StateType.Win, side: "black", reason: WinReason.Mate });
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
  assert.equal(engine.stops, 1);
  answer.resolve({ from: "e2", to: "e3" });
  await playing;
  assert.deepEqual(game.state, { state: StateType.Win, side: "black", reason: WinReason.Timeout });
  assert.equal(game.moves.length, 0);
  assert.deepEqual(engine.searches, [start]);
});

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

test("hint replays the whole repetition window and trims it after a pawn move or undo", async (t) => {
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
  await game.getHint();
  assert.equal(engine.searches.at(-1), latestOnly);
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
  assert.deepEqual(engine.checkerRequests, [position, promoted]);
  assert.equal(game.moves[0].coronationPosition, position);
  assert.equal(game.moves[1].piece.role, "q-piece");
  engine.search = () => undefined;
  await game.getHint();
  assert.deepEqual(engine.searches, [position, `${position} Qc8c7`]);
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
  assert.deepEqual(engine.legalRequests, [beforePinnedRookMate, afterPinnedRookMate]);
  await game.undoMove(0);
  assert.equal(game.check, undefined);
});

test("restoring a saved false stalemate corrects the result and final move", async (t) => {
  const { game, engine } = setup();
  t.after(() => game.dispose());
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
    assert.equal(engine.fenRequests.length, 1, "undo does not replay a move or credit its clock again");
    game.resign();
    assert.deepEqual(game.state, { state: StateType.Win, side: "black", reason: WinReason.Resign });
    assert.equal(game.canUndo(0), true);
    await game.undoMove(0);
    assert.equal(game.currentMove, 0);
    assert.equal(game.moves.length, count);
    assert.equal(game.fen?.to, afterWhite);
  });
}

test("full undo can go further back; single undo is restricted to the last own move", async (t) => {
  for (const undo of [UndoMove.Single, UndoMove.Full]) {
    const { game, engine } = setup();
    t.after(() => game.dispose());
    const six = [...history(5), { ...history(4)[3], fen: afterBlackAgain }];
    engine.legal.set(afterBlackAgain, { destinations: { e3: ["e4"] }, promotions: {} });
    await game.restoreGame(save(start, { undo }, six));
    assert.equal(game.canUndo(4), true);
    assert.equal(game.canUndo(2), undo === UndoMove.Full);
  }
});

for (const [type, value, accepted] of [
  [ScoreType.Chances, 19, true],
  [ScoreType.Chances, 20, false],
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

test("a move that completes after the clock reaches zero loses even before the next display tick", async (t) => {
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
  assert.equal(await moving, false);
  assert.deepEqual(game.state, { state: StateType.Win, side: "black", reason: WinReason.Timeout });
  assert.equal(game.clocks.white.totalMs, 5000);
  assert.equal(game.moves.length, 0);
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
  assert.equal(engine.stops, 1);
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
