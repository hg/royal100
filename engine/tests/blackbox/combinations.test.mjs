import assert from "node:assert/strict";
import { test } from "node:test";
import { draw, errorCode, legal, sameState, state, win, worker } from "./engine.mjs";

const promotionFen = "1q7k/P9/s9/55/55/55/55/55/2S7/K8T w - Ss - 99 7";
const castlingFen = "r3k4r/55/6s3/55/55/1p8/1p1S6/55/2P7/3K3R1R w Hkq Ss - 99 17";

function swapCase(text) {
  return text.replace(/[a-z]/gi, letter => letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase());
}

function mirrorSquares(text) {
  return text.replace(/([a-j])(10|[1-9])/g, (_, file, rank) => `${file}${11 - Number(rank)}`);
}

const opposite = { white: "black", black: "white" };

function mirrorRights(rights) {
  if (rights === "-") return rights;
  const white = rights.replace(/[a-z]/g, "");
  const black = rights.replace(/[A-Z]/g, "");
  return swapCase(black + white);
}

function mirrorFen(fen, openingTurn) {
  const [board, turn, castle, coronation, ep, half, full] = fen.split(" ");
  // Both starts use the same fullmove number. After an odd number of plies,
  // only the side that started as Black has counted an extra fullmove.
  const offset = turn === openingTurn ? 0 : turn === "b" ? 1 : -1;
  return [
    swapCase(board.split("/").reverse().join("/")), turn === "w" ? "b" : "w",
    mirrorRights(castle), mirrorRights(coronation), mirrorSquares(ep), half, Number(full) + offset,
  ].join(" ");
}

function mirrorState(s, openingTurn) {
  const record = s.record && { ...s.record, action: mirrorSquares(s.record.action) };
  if (record?.moving) record.moving = swapCase(record.moving);
  if (record?.captured) record.captured = swapCase(record.captured);
  if (record?.castle) record.castle = mirrorSquares(record.castle);
  return {
    ...s,
    fen: mirrorFen(s.fen, openingTurn),
    turn: opposite[s.turn],
    checkers: s.checkers.map(mirrorSquares),
    legal: s.legal.map(mirrorSquares),
    record,
    pending: s.pending && { before: mirrorFen(s.pending.before, openingTurn), capture: mirrorSquares(s.pending.capture) },
    result: s.result?.side ? { ...s.result, side: opposite[s.result.side] } : s.result,
  };
}

function assertClocks(before, after) {
  const choice = before.pending !== null;
  const reset = after.record.moving?.toLowerCase() === "p" || Boolean(after.record.captured);
  assert.equal(after.turn, choice ? before.turn : opposite[before.turn]);
  assert.equal(after.halfMoves, choice ? before.halfMoves : reset ? 0 : before.halfMoves + 1);
  const fullmove = s => Number(s.fen.split(" ").at(-1));
  assert.equal(fullmove(after), fullmove(before) + Number(!choice && before.turn === "black"));
}

// Walk a few extra actions beyond the targeted branch. Sorting the moves makes
// a seed independent of the engine's move order.
async function explore(rules, fen, prefix, seed) {
  const openingTurn = fen.split(" ")[1];
  const position = { fen };
  let s = await state(rules, "verify", position);
  let mirrored = await state(rules, "verify", { fen: mirrorFen(fen, openingTurn) });
  sameState(mirrored, mirrorState(s, openingTurn));
  const states = [s];
  const actions = [];
  let random = seed;
  try {
    for (let i = 0; i < prefix.length + 12; i++) {
      if (s.result !== null && i >= prefix.length) break;
      const moves = [...s.legal].sort();
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const action = prefix[i] ?? moves[Math.floor((random / 2 ** 32) * moves.length)];
      actions.push(action);
      assert.ok(moves.includes(action), `missing ${action} in ${s.fen}`);
      const next = await state(rules, "apply", s, action);
      const reflected = await state(rules, "apply", mirrored, mirrorSquares(action));
      assertClocks(s, next);
      assertClocks(mirrored, reflected);
      sameState(reflected, mirrorState(next, openingTurn));
      if (i < prefix.length || i % 4 === 0) {
        const checked = await state(rules, "verify", { fen: next.fen, pending: next.pending });
        sameState(checked, { ...next, record: next.pending ? next.record : null });
      }
      states.push(next);
      s = next;
      mirrored = reflected;
    }
    const reply = await rules({ op: "replay", position, actions });
    assert.equal(reply.states?.length, states.length, JSON.stringify({ code: reply.code, index: reply.index }));
    for (const [index, snapshot] of reply.states.entries()) sameState(snapshot, states[index]);
  } catch (cause) {
    throw new Error(`Combination failed: ${JSON.stringify({ fen, seed, prefix, actions })}`, { cause });
  }
  return states;
}

function boardWith(pieces) {
  const ranks = Array.from({ length: 10 }, () => Array(10).fill("."));
  for (const [square, piece] of Object.entries(pieces)) {
    ranks[10 - Number(square.slice(1))][square.charCodeAt(0) - "a".charCodeAt(0)] = piece;
  }
  return ranks.map(rank => rank.join("").replace(/\.+/g, empty => empty.length === 10 ? "55" : String(empty.length)))
    .join("/");
}

test("generated combinations: every occupancy pattern for centre and edge royal walls", async t => {
  const { rules } = await worker(t);
  for (const [file, wall] of [["e", ["d6", "e6", "f6"]], ["a", ["a6", "b6"]], ["j", ["i6", "j6"]]]) {
    for (const royal of ["s", "t"]) {
      for (let mask = 0; mask < 2 ** wall.length; mask++) {
        const pieces = { e10: "k", [`${file}5`]: "K", [`${file}7`]: royal };
        wall.forEach((square, i) => {
          if (mask & (1 << i)) pieces[square] = "P";
        });
        const fen = `${boardWith(pieces)} w - ${royal === "s" ? "s" : "-"} - 0 1`;
        const original = await state(rules, "verify", { fen });
        const reflected = await state(rules, "verify", { fen: mirrorFen(fen, "w") });
        const checkers = mask === 2 ** wall.length - 1 ? [] : [`${file}7`];
        assert.deepEqual(original.checkers, checkers, fen);
        assert.deepEqual(reflected.checkers, checkers.map(mirrorSquares), reflected.fen);
        sameState(reflected, mirrorState(original, "w"));
      }
    }
  }
});

test("generated combinations: four capture-promotions, both coronation choices and prince succession", async t => {
  const { rules } = await worker(t);
  for (const promotion of "qrbn") {
    for (const choice of ["accept", "decline"]) {
      const capture = `a9b10${promotion}`;
      const promotedWithCheck = promotion === "q" || promotion === "r";
      const succession = choice === "accept" && !promotedWithCheck;
      const prefix = succession ? [capture, choice, "a8a1"] : [capture, choice];
      const [, promoted, chosen, afterSuccession] = await explore(rules, promotionFen, prefix, 5100 + promotion.charCodeAt(0));
      assert.deepEqual(promoted.pending, { before: promotionFen, capture });
      assert.deepEqual(promoted.record, { action: capture, moving: "P", captured: "q", promotion });
      assert.deepEqual(promoted.checkers, promotedWithCheck ? ["b10"] : []);
      assert.equal(chosen.fen.split(" ")[3], "S");
      if (succession) {
        legal(chosen, ["a8a1"]);
        assert.equal(afterSuccession.record.captured, "K");
        assert.deepEqual(afterSuccession.checkers, ["a1"]);
      } else {
        assert.deepEqual(chosen.result, choice === "accept" ? win("white") : null, chosen.fen);
      }
    }
  }
});

test("generated combinations: competing en passant and Royal 960 castling branches at the clock limit", async t => {
  const { rules } = await worker(t);
  for (const [reply, seed] of [["b4c3", 3187], ["b5c4", 4037], ["e10a10", 9211]]) {
    const [, pushed, afterReply, castled] = await explore(rules, castlingFen, ["c2c5", reply, "d1h1"], seed);
    assert.equal(pushed.fen.split(" ")[4], "c2c5");
    for (const move of ["b4c3", "b5c4", "e10a10"]) assert.ok(pushed.legal.includes(move), move);
    assert.ok(!pushed.legal.includes("e10j10"), "the rook on h1 attacks Black's kingside destination");
    assert.equal(afterReply.fen.split(" ")[4], "-");
    assert.equal(afterReply.record.captured, reply === "e10a10" ? null : "P");
    assert.equal(castled.fen.split(" ")[2], reply === "e10a10" ? "-" : "kq");
    assert.equal(castled.record.castle, "d1h1");
  }
  const [, early] = await explore(rules, castlingFen.replace("99 17", "98 17"), ["d1h1"], 2017);
  const [, atLimit] = await explore(rules, castlingFen, ["d1h1"], 2017);
  assert.equal(early.result, null);
  assert.deepEqual(atLimit.result, draw("FiftyMoves"));
});

test("generated combinations: reject an otherwise valid-looking move at the right replay index", async t => {
  const { rules } = await worker(t);
  for (const [fen, actions] of [
    [promotionFen, ["a9b10n", "j10j9"]], // A coronation decision must come first.
    [promotionFen, ["a9b10n", "accept", "j10j9"]], // Taking the attacked king is mandatory.
    [castlingFen, ["c2c5", "e10j10"]], // Black cannot castle onto the attacked h-file.
    [castlingFen, ["c2c5", "e10a10", "d1h1", "b4c3"]], // Castling used the en passant turn.
    [castlingFen, ["d1h1", "e10a10"]], // The first castle reached the halfmove limit.
  ]) {
    const op = "replay";
    await errorCode(rules, { op, position: { fen }, actions }, "illegal_action", actions.length - 1);
    await errorCode(rules, { op, position: { fen: mirrorFen(fen, "w") }, actions: actions.map(mirrorSquares) },
      "illegal_action", actions.length - 1);
  }
});
