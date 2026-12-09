import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Game, OpponentType, StateType, WinReason } from "../src/game/game.ts";
import type { Move } from "../src/game/game.ts";
import { parseState, recoverCoronationTimeout } from "../src/game/state.ts";
import type { SerializedState } from "../src/game/state.ts";
import { fen, pawn, queen, save, ScriptedEngine } from "./fixtures.ts";

const position = fen({ a1: "K", j7: "k", b8: "R", c8: "s" }, "black", "- s - 0 1");
const capture: Move = {
  from: "b2", to: "b8", color: "white", captured: queen,
  piece: { ...pawn, role: "r-piece" }, fen: position, check: false, mate: false,
};
const rejected: Move = { ...capture, from: "f2", to: "f3", piece: pawn, captured: undefined };
const reply: Move = {
  ...rejected, from: "c8", to: "c7", color: "black", piece: queen,
  fen: fen({ a1: "K", j7: "k", b8: "R", c7: "q" }),
};

function timedOut(moves: Move[] = [capture, rejected, reply]): SerializedState {
  const state = save(position, { opponent: OpponentType.Computer, totalTime: 900 }, moves);
  state.state = { state: StateType.Win, side: "white", reason: WinReason.Timeout };
  state.clocks.white.remaining = 34250;
  state.clocks.black.remaining = 0;
  return state;
}

test("version-one saves retain optional promotion history and fractional times", () => {
  const state = timedOut([{ ...capture, coronationPosition: `${position} moves b2b8` }, rejected, reply]);
  state.clocks.white.remaining += 0.25;
  const json = JSON.stringify(state);
  assert.equal(JSON.stringify(parseState(json)), json);
});

test("saves with the previous Auto mode name still load", () => {
  const state = save(position, { opponent: OpponentType.Auto });
  const oldSave = { ...state, config: { ...state.config, opponent: "ComputerVsComputer" } };
  assert.deepEqual(parseState(JSON.stringify(oldSave)), state);
});

test("malformed, unsupported or incomplete saves are rejected at import", () => {
  const state = timedOut();
  const invalid = [
    "undefined", "{", "null", "[]", "{}",
    JSON.stringify({ ...state, version: 2 }),
    JSON.stringify({ ...state, state: { state: StateType.Win, reason: WinReason.Timeout } }),
    JSON.stringify({ ...state, config: { ...state.config, opponent: "Remote" } }),
    JSON.stringify({ ...state, clocks: { ...state.clocks, white: { remaining: -1, total: 900 } } }),
    JSON.stringify({ ...state, moves: [{ ...capture, to: "x9" }] }),
    JSON.stringify({ ...state, moves: [{ ...capture, fen: "bad fen" }] }),
  ];
  for (const json of invalid) {
    assert.equal(parseState(json), undefined, json);
  }
});

test("legacy recovery removes failed coronation moves and restores the computer clock without mutating the save", () => {
  const state = timedOut([capture, rejected, rejected, reply]);
  const copy = structuredClone(state);
  const recovered = recoverCoronationTimeout(state);
  assert.deepEqual(recovered?.state, { state: StateType.Playing });
  assert.deepEqual(recovered?.moves, [capture]);
  assert.equal(recovered?.clocks.black.remaining, state.clocks.white.remaining);
  assert.equal(recovered?.clocks.black.total, state.clocks.black.total);
  assert.deepEqual(state, copy);
});

test("ordinary timeouts, later play and losses without coronation rights are not recovered", () => {
  const noRights = position.replace(" b - s ", " b - - ");
  const cases = [
    timedOut([capture, reply]),
    timedOut([capture, rejected, reply, rejected]),
    timedOut([{ ...capture, fen: noRights }, { ...rejected, fen: noRights }, reply]),
    { ...timedOut(), state: { state: StateType.Win, side: "black", reason: WinReason.Timeout } as const },
    { ...timedOut(), config: { ...timedOut().config, opponent: OpponentType.Human } },
  ];
  for (const state of cases) {
    assert.equal(recoverCoronationTimeout(state), undefined);
  }
});

test("the original timeout save resumes after move 55 and applies the computer's coronation", async (t) => {
  const fixture = await readFile(new URL("./data/coronation-timeout.royal100", import.meta.url), "utf8");
  const original = parseState(fixture);
  assert(original);
  assert.equal(original.moves.length, 57);
  assert.equal(original.clocks.black.remaining, 0);
  const recovered = recoverCoronationTimeout(original);
  assert(recovered);
  assert.equal(recovered.moves.length, 55);
  assert.equal(recovered.clocks.black.remaining, original.clocks.white.remaining);

  const beforeCapture = recovered.moves[53].fen;
  const capture = recovered.moves[54];
  assert.equal(capture.from + capture.to, "j1c1");
  const coronation = `${beforeCapture} moves j1c1`;
  const reply = "r111k1tb11/111111ppp1/1111111111/1111pp1111/pp1111111r/111111P1pP/111q111111/1P11R11111/P1111KNP11/11R1111111 w q - -  0 29";
  const engine = new ScriptedEngine();
  engine.replies.set(coronation, capture.fen);
  engine.replies.set(`${coronation} Qd8d4`, reply);
  engine.legal.set(coronation, { destinations: { d8: ["d4"] }, promotions: {} });
  engine.legal.set(reply, { destinations: { c1: ["c2"] }, promotions: {} });
  engine.search = () => ({ from: "d8", to: "d4", coronation: "Q" });
  const game = new Game({
    createEngine: () => engine,
    choosePromotion: async () => { throw new Error("Unexpected pawn promotion"); },
    confirmPrincessPromotion: async () => { throw new Error("Unexpected coronation dialog"); },
    now: () => 0,
  });
  t.after(() => game.dispose());
  await game.restoreGame(recovered);
  assert.deepEqual(engine.searches, [coronation]);
  assert.equal(game.moves.length, 56);
  const last = game.moves.at(-1);
  assert.equal(last?.piece.role, "q-piece");
  assert.equal(last?.piece.color, "black");
  assert.equal(game.state.state, StateType.Playing);
  assert.equal(game.clocks.black.isActive, false);
  assert.equal(game.clocks.white.isActive, true);
});
