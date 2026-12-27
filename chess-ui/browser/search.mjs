import assert from "node:assert/strict";
import fixtures from "../test/data/coronation-rules.json" with { type: "json" };
import { native } from "./rules.mjs";
import { fens } from "../src/utils/consts.ts";
import { parseBestChoice } from "../src/utils/chess.ts";

export async function searches(run) {
  let sequence = 0;
  async function go(f,command,actions=[f.capture]) {
    const id = String(++sequence);
    const replay = {id,op:"replay",position:{fen:f.startFen},actions};
    const response = await run("rules "+JSON.stringify(replay));
    assert.ok(JSON.parse(response.at(-1).slice(7)).states);
    const installed = await run("rules "+JSON.stringify({id,op:"install",verified:id}));
    assert.equal(JSON.parse(installed.at(-1).slice(7)).installed,true);
    return run("go "+command);
  }
  await run("setoption name Threads value 2\nisready");
  const block = fixtures[4];
  for (const depth of [0,1,2]) {
    for (const filter of [""," searchmoves accept"," searchmoves decline"]) {
      const lines = await go(block,`depth ${depth}${filter}`);
      const best = parseBestChoice(lines.at(-1));
      assert.equal(best.choice,filter.endsWith("decline")?"decline":"accept");
      if (best.choice==="accept" && depth) assert.match(lines.at(-1),/reply a9j9$/);
      else assert.equal(best.reply,undefined);
    }
    const mate = await go(fixtures[5],`depth ${depth}`);
    assert.match(mate.at(-2),/score mate 0/);
    assert.match(mate.at(-1),/^bestchoice (accept|decline)$/);
  }
  const internal = await go(block,"depth 2 searchmoves j2j8",[]);
  assert.match(internal.at(-2),/pv j2j8 accept a9j9/);
  assert.match((await go(fixtures[2],"depth 1 searchmoves accept")).at(-1),/accept reply a8a1/);
  assert.equal((await go(block,"depth 1 searchmoves a9j9")).at(-1),"error invalid_filter");
  const interrupted = await go(block,"infinite\nstop");
  assert.ok(parseBestChoice(interrupted.at(-1)));
  await run("setoption name MultiPV value 2\nisready");
  const cycle = ["b1c3","b10c8","c3b1","c8b10"];
  const ordinary = await go({startFen:fens.start},"depth 2 searchmoves a2a3 b1c3",[...cycle,...cycle]);
  assert.match(ordinary.at(-1),/^bestmove (a2a3|b1c3)/);
  assert.ok(ordinary.some(line=>line.includes("multipv 2")));

  await run("setoption name Threads value 1\nsetoption name MultiPV value 1\nisready");
  const rookEnding = "55/55/55/55/55/55/5K4/55/3k4r1/55 w - - - 1 106";
  const kingShuffle = ["f4g4", "d2c2", "g4f4", "c2d2"];
  const repeated = await go({ startFen: rookEnding }, "depth 1 searchmoves f4g4",
                            [...kingShuffle, ...kingShuffle]);
  assert.match(repeated.at(-2), /score cp -[1-9]\d+/);

  // Replay the rook ending from the reported draw at the same search depth.
  const moves = [];
  let result;
  for (let ply = 0; ply <= 80; ply++) {
    const position = moves.length ? `${rookEnding} moves ${moves.join(" ")}` : rookEnding;
    result = await run(`position fen ${position}\ngo depth 10`);
    const move = result.at(-1).match(/^bestmove (\S+)/)?.[1];
    assert.ok(move, result.at(-1));
    if (move === "(none)") break;
    moves.push(move);
  }
  assert.equal(result.at(-1), "bestmove (none)");
  assert.match(result.at(-2), /depth 0 score mate 0/);
  assert.equal(moves.length % 2, 0, "Black should deliver mate");

  // At move 112 in save.royal100, Black can get the rook ahead of the c-pawn
  // before the white king can escort it.
  await run("ucinewgame\nisready");
  const pawnRace = "55/55/55/K1P7/55/55/55/8k1/1r8/55 b - - - 2 112";
  const blockade = await go({startFen:pawnRace}, "depth 8", []);
  assert.match(blockade.at(-1), /^bestmove b2b(?:9|10)\b/);

  // Once the king guards the pawn, taking it from behind just trades the rook.
  const guardedPawn = "55/55/1KP7/55/55/55/55/8k1/2r7/55 b - - - 2 114";
  const trade = await go({startFen:guardedPawn}, "depth 1 searchmoves c2c8", []);
  assert.match(trade.at(-2), /score cp 0\b/);

  // The confined king in loop.royal100 can be mated in six, even at depth one.
  const queenEnding = "55/55/9k/2K7/55/8Q1/55/55/55/55 w - - - 2 129";
  const queenLine = [];
  for (let ply = 0; ply < 11; ply++) {
    const lines = await go({startFen:queenEnding}, "depth 1", queenLine);
    const mateIn = Math.ceil((11 - ply) / 2) * (ply % 2 ? -1 : 1);
    assert.match(lines.at(-2), new RegExp(`score mate ${mateIn}\\b`));
    const move = lines.at(-1).match(/^bestmove ([a-j]\d+[a-j]\d+)\b/)?.[1];
    assert.ok(move, lines.at(-1));
    queenLine.push(move);
  }
  assert.equal(queenLine[0], "c7d8", "prefer the direct king move when it mates as fast");
  const queenMate = await go({startFen:queenEnding}, "depth 1", queenLine);
  assert.equal(queenMate.at(-1), "bestmove (none)");
  assert.match(queenMate.at(-2), /depth 0 score mate 0/);

  const blackQueen = "55/55/55/55/8q1/55/2k7/9K/55/55 b - - - 2 129";
  assert.match((await go({startFen:blackQueen}, "depth 1", [])).at(-2), /score mate 6\b/);
  for (const [halfMoves, score] of [[89, /score mate 6\b/], [90, /score cp 0\b/]]) {
    const startFen = queenEnding.replace(" 2 129", ` ${halfMoves} 129`);
    assert.match((await go({startFen}, "depth 1", [])).at(-2), score);
  }
  const looseQueen = "55/8Q1/9k/55/55/55/55/55/55/K9 b - - - 0 1";
  const capture = await go({startFen:looseQueen}, "depth 1", []);
  assert.match(capture.at(-2), /score cp 0\b/);
  assert.equal(capture.at(-1), "bestmove j8i9");

  // The score for Black should worsen as White's passed pawn nears rank ten.
  const pawnScores = [];
  for (const ranks of ["55/55/P9", "55/P9/55", "P9/55/55"]) {
    const startFen = `9k/${ranks}/55/55/55/55/K9/55 b - - - 0 1`;
    const pawn = await go({ startFen }, "depth 1 searchmoves j10i10", []);
    const score = pawn.at(-2).match(/score cp (-?\d+)/);
    assert.ok(score, pawn.at(-2));
    pawnScores.push(Number(score[1]));
  }
  assert.ok(pawnScores[0] > pawnScores[1] && pawnScores[1] > pawnScores[2], pawnScores.join(", "));

  // At move 95 in 2.royal100, promoting must not discard the evaluation
  // bonuses for the remaining passed pawns and make a king shuffle look better.
  const promotionEnding = "55/55/2k7/55/55/55/55/1p8/p2K2p1p1/1r8 b - - - 3 95";
  for (const depth of [1, 8]) {
    await run("ucinewgame\nisready");
    const promotion = await go({startFen:promotionEnding}, `depth ${depth}`, []);
    assert.match(promotion.at(-1), /^bestmove (a2a1q|g2g1q|i2i1q)\b/);
  }

  // After White retreats the bishop in 3.royal100, Black can use the
  // g-pawn to force a trade into rook and pawn versus king.
  const twoPassers = {startFen: "55/55/55/55/3B6/p9/55/5kp3/5r4/2K7 b - - - 3 91"};
  const gPromotion = /^g2g1[qrbn]$/;
  for (const prefix of [[], ["f3g4", "c1b1"]]) {
    await run("ucinewgame\nisready");
    const line = [...prefix];
    for (let ply = 0; ply < 7; ply++) {
      const result = await go(twoPassers, "depth 8", line);
      const move = result.at(-1).match(/^bestmove ([a-j]\d+[a-j]\d+[a-z]?)\b/)?.[1];
      assert.ok(move, result.at(-1));
      line.push(move);
      if (gPromotion.test(move)) break;
    }
    assert.match(line.at(-1), gPromotion, line.join(" "));
  }

  // The engine must still take a two-knight mate when one is available.
  const knightMate = "9k/7K2/7N2/6N3/55/55/55/55/55/55 w - - - 99 1";
  const mate = await go({ startFen: knightMate }, "depth 1", []);
  assert.match(mate.at(-2), /score mate 1/);
  assert.equal(mate.at(-1), "bestmove g7i8");
}

if (import.meta.main) {
  const worker = native();
  try {
    await searches(async command=>{
      const lines = [await worker.next(command)];
      while (!/^(rules:|best|error|readyok)/.test(lines.at(-1))) lines.push(await worker.next());
      return lines;
    });
    console.log("search fixtures passed");
  } finally { worker.close(); }
}
