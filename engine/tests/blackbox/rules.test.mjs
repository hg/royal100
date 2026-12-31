import assert from "node:assert/strict";
import { test } from "node:test";
import coronations from "../../../chess-ui/test/data/coronation-rules.json" with { type: "json" };
import {
  cycle, draw, errorCode, launch, legal, rulesClient, sameState, startFen, state, transition, wasmScript, win, worker,
} from "./engine.mjs";
import { castleFen, enPassantFen, innerRookFen } from "./positions.mjs";

test("rules transport: pipelining, error recovery and clean EOF", async t => {
  const { engine } = await worker(t);
  const position = { fen: startFen };
  engine.send([
    JSON.stringify({ id: "one", op: "inspect", position }),
    "{malformed",
    JSON.stringify({ id: "two", op: "apply", position, action: "a2a5" }),
    "{} trailing",
    JSON.stringify({ id: "three", op: "inspect", position }),
  ].map(line => wasmScript ? `rules ${line}` : line).join("\n"));

  async function read() {
    const line = await engine.line();
    if (!wasmScript) return JSON.parse(line);
    assert.match(line, /^rules: /);
    return JSON.parse(line.slice(7));
  }
  const first = await read();
  assert.equal(first.id, "one");
  assert.equal(first.state.fen, startFen);
  assert.deepEqual(await read(), { id: "", code: "invalid_request" });
  const applied = await read();
  assert.equal(applied.id, "two");
  assert.equal(applied.state.fen, "rnbskqtbnr/pppppppppp/55/55/55/P9/55/55/1PPPPPPPPP/RNBSKQTBNR b KQkq Ss - 0 1");
  assert.deepEqual(await read(), { id: "", code: "invalid_request" });
  const last = await read();
  assert.equal(last.id, "three");
  sameState(last.state, first.state);
  await engine.exit();
});

test("rules requests: reject malformed envelopes and actions, echo request IDs", async t => {
  const { rules } = await worker(t);
  const position = { fen: startFen };
  for (const body of [
    { id: "", op: "inspect" },
    { id: "x".repeat(129), op: "inspect" },
    { op: "INSTALL" },
    { op: "whatever" },
    { op: "replay" },
    { op: "replay", actions: "b1c3" },
    { op: "replay", actions: Array(513).fill("b1c3") },
  ]) await errorCode(rules, { position, ...body }, "invalid_request");
  await errorCode(rules, { op: "install", verified: "none" }, wasmScript ? "invalid_history" : "invalid_request");
  assert.equal((await rules({ id: "x".repeat(128), op: "inspect", position })).state.fen, startFen);
  await errorCode(rules, { op: "inspect" }, "invalid_position");
  for (const action of [null, 42, "", "A2A3", "a2a2", "j:k:", "b9b8", "accept", "a2k3"]) {
    await errorCode(rules, { op: "apply", position, action }, "illegal_action");
  }
  const { states } = await rules({ op: "replay", position, actions: [] });
  assert.equal(states.length, 1);
  sameState(states[0], await state(rules, "inspect", position));
});

test("FEN validation rejects invalid board geometry, pieces, rights, targets and counters", async t => {
  const { rules } = await worker(t);
  const [board] = startFen.split(" ");
  for (const [name, fen] of [
    ["ten written as 10", startFen.replace("55", "10")],
    ["short rank", startFen.replace("55", "54")],
    ["long rank", startFen.replace("55", "56")],
    ["missing rank", startFen.replace("/55/", "/")],
    ["unknown piece", startFen.replace("RNBS", "RNXS")],
    ["missing king", startFen.replace("KQT", "1QT")],
    ["two kings", startFen.replace("KQT", "KKT")],
    ["two princes", startFen.replace("KQT", "KTT")],
    ["two princesses", startFen.replace("KQT", "KST")],
    ["eleventh pawn", startFen.replace("/55/", "/P9/")],
    ["pawn on home rank", startFen.replace("RNBS", "PNBS")],
    ["promotion without a missing pawn", startFen.replace("/55/", "/Q9/")],
    ["unknown colour", `${board} x KQkq Ss - 0 1`],
    ["missing castling rook", startFen.replace("RNBS", "1NBS")],
    ["two castling rights on one flank", startFen.replace("KQkq", "KJkq")],
    ["castling king off home rank", startFen.replace("KQT", "1QT").replace("PPPPPPPPPP", "PPPPKPPPPP")],
    ["castling names a non-rook", startFen.replace("KQkq", "BQkq")],
    ["unknown castling flag", startFen.replace("KQkq", "X")],
    ["right without princess", startFen.replace("RNBS", "RNB1")],
    ["unknown coronation flag", startFen.replace("Ss", "Q")],
    ["incorrect en passant turn", enPassantFen.replace(" b ", " w ")],
    ["en passant as target square", enPassantFen.replace("a2a5", "a4")],
    ["en passant on wrong file", enPassantFen.replace("a2a5", "a2b5")],
    ["en passant with occupied origin", enPassantFen.replace("/1p8/55/55/", "/1p8/55/P9/")],
    ["en passant without pushed pawn", enPassantFen.replace("Pp8", "1p8")],
    ["negative clock", startFen.replace("0 1", "-1 1")],
    ["zero fullmove", startFen.replace("0 1", "0 0")],
    ["counter overflow", startFen.replace("0 1", "0 999999999999")],
    ["missing field", `${board} w KQkq - 0 1`],
    ["extra field", `${startFen} extra`],
  ]) {
    const reply = await rules({ op: "inspect", position: { fen } });
    assert.equal(reply.code, "invalid_position", `${name}: ${fen}`);
  }
  const expanded = startFen.replaceAll("55", "1111111111").replace("0 1", "00 001");
  assert.equal((await state(rules, "inspect", { fen: expanded })).fen, startFen);
  const outerNamed = castleFen.replace("KQkq", "JAja");
  assert.equal((await state(rules, "inspect", { fen: outerNamed })).fen, castleFen);
});

for (const fixture of coronations) {
  test(`coronation: ${fixture.name}`, async t => {
    const { rules } = await worker(t);
    const { startFen: fen, capture, captureFen, pending } = fixture;
    const before = { fen };
    const initial = await state(rules, "verify", before);
    assert.equal(initial.legal.includes(capture), fixture.legal);
    if (!fixture.legal) {
      await errorCode(rules, { op: "apply", position: before, action: capture }, "illegal_action");
      return;
    }
    const captured = await transition(rules, before, capture, captureFen, { moving: "R", captured: "q" });
    assert.deepEqual(captured.pending, pending ? { before: fen, capture } : null);
    if (!pending) return;

    assert.equal(captured.result, null);
    const checkpoint = { fen: captureFen, pending: captured.pending };
    sameState(await state(rules, "verify", checkpoint), captured);
    const withoutContext = await state(rules, "inspect", { fen: captureFen });
    assert.equal(withoutContext.pending, null);
    assert.ok(!withoutContext.legal.includes("accept"));
    await errorCode(rules, { op: "inspect", position: { ...checkpoint, fen } }, "invalid_position");
    await errorCode(rules, {
      op: "inspect", position: { fen: captureFen, pending: { before: fen, capture: "a2j9" } },
    }, "invalid_position");
    await errorCode(rules, { op: "apply", position: checkpoint, action: "j10i10" }, "illegal_action");

    for (const choice of ["accept", "decline"]) {
      const chosen = await state(rules, "apply", checkpoint, choice);
      assert.equal(chosen.pending, null);
      assert.equal(chosen.turn, captured.turn);
      assert.equal(chosen.halfMoves, captured.halfMoves);
      assert.deepEqual(chosen.record, { action: choice });
      if (fixture[choice]) {
        const expected = fixture[choice];
        assert.equal(chosen.fen, expected.fen);
        assert.deepEqual(chosen.result, expected.result);
        if (expected.legalMoves) legal(chosen, expected.legalMoves);
        if (expected.reply) {
          const replied = await state(rules, "apply", chosen, expected.reply);
          assert.equal(replied.fen, expected.afterReplyFen);
        }
      }
      const { states } = await rules({ op: "replay", position: before, actions: [capture, choice] });
      assert.equal(states.length, 3);
      for (const [index, expected] of [initial, captured, chosen].entries()) sameState(states[index], expected);
      await errorCode(rules, { op: "apply", position: chosen, action: choice }, "illegal_action");
    }
  });
}

test("coronation: capturing the princess removes the right and promotion can trigger a choice", async t => {
  const { rules } = await worker(t);
  const princess = await transition(rules, { fen: "8k1/55/55/55/55/55/55/55/s8R/4K5 w - s - 7 3" },
    "j2a2", "8k1/55/55/55/55/55/55/55/R9/4K5 b - - - 0 3", { moving: "R", captured: "s" });
  assert.equal(princess.pending, null);

  const fen = "1q7k/P9/9s/55/55/55/55/55/55/K9 w - s - 0 1";
  const pending = await transition(rules, { fen }, "a9b10n", "1N7k/55/9s/55/55/55/55/55/55/K9 b - s - 0 1",
    { moving: "P", captured: "q", promotion: "n" });
  assert.deepEqual(pending.pending, { before: fen, capture: "a9b10n" });
  await transition(rules, pending, "accept", "1N7k/55/9q/55/55/55/55/55/55/K9 b - - - 0 1", {});

  // White's choice after a Black capture does not increment the fullmove again.
  const mirrored = "k9/55/55/55/55/55/55/9S/p9/1Q7K b - S - 0 9";
  const white = await transition(rules, { fen: mirrored }, "a2b1n", "k9/55/55/55/55/55/55/9S/55/1n7K w - S - 0 10",
    { moving: "p", captured: "Q", promotion: "n" });
  assert.deepEqual(white.pending, { before: mirrored, capture: "a2b1n" });
  const crowned = await transition(rules, white, "accept", "k9/55/55/55/55/55/55/9Q/55/1n7K w - - - 0 10", {});
  assert.equal(crowned.turn, "white");
});

test("adjudication: mate, stalemate and insufficient material precede the halfmove limit", async t => {
  const { rules } = await worker(t);
  for (const half of [99, 100]) {
    for (const [board, result, checkers] of [
      ["55/55/55/55/55/55/55/2k7/1q8/K9", win("black"), ["b2"]],
      ["9k/55/55/55/55/55/55/1q8/55/K9", draw("Stalemate"), []],
      ["9k/55/55/55/55/55/55/55/55/K9", draw("InsufficientMaterial"), []],
      ["r1bs2t1nr/pppppk1ppp/2n3p3/55/55/55/3p6/2N1q2PP1/PP3RP2P/6KBNR", win("black"), []],
      ...["N", "B"].map(piece => [
        `9k/55/55/55/55/55/55/55/2${piece}7/K9`, draw("InsufficientMaterial"), [],
      ]),
    ]) {
      const s = await state(rules, "verify", { fen: `${board} w - - - ${half} 1` });
      assert.deepEqual(s.checkers, checkers);
      assert.deepEqual(s.result, result, s.fen);
    }
  }

  const beforeLimit = { fen: "n8k/55/55/55/55/55/55/55/1N8/K9 w - - - 99 1" };
  const limit = await transition(rules, beforeLimit, "b2c4", "n8k/55/55/55/55/55/2N7/55/55/K9 b - - - 100 1",
    { moving: "N", captured: null });
  assert.deepEqual(limit.result, draw("FiftyMoves"));
  await errorCode(rules, { op: "apply", position: limit, action: "j10i10" }, "illegal_action");
  const push = await state(rules, "apply", { fen: startFen.replace("0 1", "99 1") }, "a2a5");
  assert.equal(push.halfMoves, 0);
  assert.equal(push.result, null);
});

test("replay only allows moves past bare kings in compatibility mode", async t => {
  const { rules } = await worker(t);
  const position = { fen: "9k/55/55/55/55/55/55/55/1r8/K9 w - - - 93 7" };
  const taken = await transition(rules, position, "a1b2", "9k/55/55/55/55/55/55/55/1K8/55 b - - - 0 7",
    { moving: "K", captured: "r" });
  assert.deepEqual(taken.result, draw("InsufficientMaterial"));
  const replay = { op: "replay", position, actions: ["a1b2", "j10i10", "b2c3"] };
  await errorCode(rules, replay, "illegal_action", 1);
  const { states } = await rules({ ...replay, allowPastInsufficientMaterial: true });
  assert.equal(states.length, 4);
  assert.equal(states.at(-1).fen, "8k1/55/55/55/55/55/55/2K7/55/55 b - - - 2 8");
  for (const s of states.slice(1)) {
    assert.deepEqual(s.result, taken.result);
    legal(s, []);
  }
  await errorCode(rules, { ...replay, actions: ["a1b2", "j10a1"], allowPastInsufficientMaterial: true },
    "illegal_action", 1);
  await errorCode(rules, {
    op: "replay", position: { fen: startFen.replace("0 1", "100 1") }, actions: ["a2a3"],
    allowPastInsufficientMaterial: true,
  }, "illegal_action", 0);
});

test("the saved self-play ending draws on the capture that leaves a lone knight", async t => {
  const { rules } = await worker(t);
  const position = { fen: "55/55/55/55/55/55/6Nn1k/7K2/55/55 w - - - 2 112" };
  const taken = await transition(rules, position, "h3h4", "55/55/55/55/55/55/6NK1k/55/55/55 b - - - 0 112",
    { moving: "K", captured: "n" });
  assert.deepEqual(taken.result, draw("InsufficientMaterial"));
  legal(taken, []);
  await errorCode(rules, { op: "apply", position: taken, action: "j4j5" }, "illegal_action");

  const replay = { op: "replay", position, actions: ["h3h4", "j4j5", "g4h2", "j5i6"] };
  await errorCode(rules, replay, "illegal_action", 1);
  const { states } = await rules({ ...replay, allowPastInsufficientMaterial: true });
  assert.equal(states.length, 5);
  assert.equal(states.at(-1).fen, "55/55/55/55/8k1/55/7K2/55/7N2/55 w - - - 3 114");
  assert.deepEqual(states.at(-1).result, taken.result);
});

test("long replay: 512 actions with clocks, repetition without an automatic draw, and error indices", async t => {
  const { rules } = await worker(t);
  const position = { fen: startFen };
  const actions = [];
  for (const file of "adehj") {
    actions.push(...Array.from({ length: 24 }, () => cycle).flat(), `${file}2${file}3`, `${file}9${file}8`);
  }
  actions.push(...Array.from({ length: 6 }, () => cycle).flat().slice(0, 22));
  assert.equal(actions.length, 512);
  const { states } = await rules({ op: "replay", position, actions });
  assert.equal(states.length, 513);
  assert.equal(states[8].fen, startFen.replace("0 1", "8 5"));
  assert.equal(states[96].halfMoves, 96);
  assert.equal(states[97].halfMoves, 0);
  assert.equal(states.at(-1).fen.split(" ").at(-1), "257");
  assert.equal(states.at(-1).halfMoves, 22);
  for (const [index, snapshot] of states.entries()) {
    assert.equal(snapshot.result, null, `snapshot ${index}`);
    assert.equal(snapshot.record?.action, actions[index - 1]);
  }
  await errorCode(rules, { op: "replay", position, actions: [...actions.slice(0, -1), "a2k3"] },
    "illegal_action", 511);
});

test("seeded games agree across step-by-step, replay, verify, and separate sessions", async t => {
  const { rules } = await worker(t);
  const uci = launch(t);
  const interactive = rulesClient(uci, true);
  for (const [fen, prefix, seed] of [
    [startFen, ["e2e5", "e9e6", "b1c3", "i10h8"], 1729],
    [innerRookFen, ["d1h1"], 404],
    [coronations[2].startFen, ["b2b8", "accept", "a8a1"], 97],
  ]) {
    let random = seed;
    const position = { fen };
    const states = [await state(rules, "inspect", position)];
    const actions = [];
    for (let index = 0; index < 40 && states.at(-1).result === null; index++) {
      const current = states.at(-1);
      const moves = [...current.legal].sort();
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const action = prefix[index] ?? moves[random % moves.length];
      assert.ok(moves.includes(action), `${current.fen} ${action}`);
      actions.push(action);
      const next = await state(rules, "apply", current, action);
      if (index % 8 === 0) {
        const checked = await state(rules, "verify", next);
        sameState(checked, { ...next, record: next.pending ? next.record : null });
      }
      states.push(next);
    }
    assert.ok(actions.length >= prefix.length);
    for (const request of [rules, interactive]) {
      const replay = await request({ op: "replay", position, actions });
      assert.equal(replay.states?.length, states.length, JSON.stringify({ fen, actions, code: replay.code }));
      replay.states.forEach((snapshot, index) => sameState(snapshot, states[index]));
    }
  }
});
