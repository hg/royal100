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

  // The six-piece position from loop game 1078 must search the same way
  // before and after the worker has solved a rook ending in another game.
  await run("setoption name Threads value 1\nisready");
  const sixPieces = { startFen: "4R5/8k1/55/9r/4B5/55/3K6/9p/55/55 b - - - 1 87" };
  const prefix = ["j3j2", "e6j1"];
  const cold = await go(sixPieces, "depth 8", prefix);
  await go({ startFen: "9k/55/7K2/55/55/55/55/55/55/R9 w - - - 0 1" }, "depth 1", []);
  await run("ucinewgame\nisready");
  const warm = await go(sixPieces, "depth 8", prefix);
  assert.equal(warm.at(-1), cold.at(-1));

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

  // Capturing the last queen leaves three pieces but still requires a coronation choice.
  const threePieceCoronation = {startFen:"k9/55/55/55/4q5/4K5/55/55/55/s9 w - s - 0 1",capture:"e5e6"};
  const coronation = await go(threePieceCoronation,"depth 1");
  assert.match(coronation.at(-1), /^bestchoice (accept|decline)\b/);
  for (const choice of ["accept","decline"]) {
    const filtered = await go(threePieceCoronation,`depth 1 searchmoves ${choice}`);
    assert.equal(parseBestChoice(filtered.at(-1)).choice,choice);
  }

  await run("setoption name MultiPV value 2\nisready");
  const cycle = ["b1c3","b10c8","c3b1","c8b10"];
  const ordinary = await go({startFen:fens.start},"depth 2 searchmoves a2a3 b1c3",[...cycle,...cycle]);
  assert.match(ordinary.at(-1),/^bestmove (a2a3|b1c3)/);
  assert.ok(ordinary.some(line=>line.includes("multipv 2")));

  await run("setoption name Threads value 1\nsetoption name MultiPV value 1\nisready");

  // Even at depth one, an unsafe check is not worth a queen the opponent can take.
  const queenSacrifice = { startFen: "9k/Q9/55/55/55/55/55/55/1P8/K9 w - - - 0 1" };
  const queenTaken = await go(queenSacrifice, "depth 1 searchmoves a9j9", []);
  assert.match(queenTaken.at(-2), /pv a9j9 j10j9$/);

  // A quiet move that hangs the queen must see the resulting rook mate at depth one.
  const hangingQueen = { startFen: "9k/55/55/55/4r5/55/Q9/55/55/K9 w - - - 0 1" };
  const rookTakesQueen = await go(hangingQueen, "depth 1 searchmoves a4e4", []);
  assert.match(rookTakesQueen.at(-2), /score mate -18 .* pv a4e4 e6e4$/);

  const rookEnding = "55/55/55/55/55/55/5K4/55/3k4r1/55 w - - - 1 106";
  const kingShuffle = ["f4g4", "d2c2", "g4f4", "c2d2"];
  const repeated = await go({ startFen: rookEnding }, "depth 1 searchmoves f4g4",
                            [...kingShuffle, ...kingShuffle]);
  assert.match(repeated.at(-2), /score mate -15\b/);

  // Black's rook from game 1226 can force mate in 36 plies. A mate on
  // the 100th halfmove wins; starting one ply closer to the limit draws.
  const rookBoard = "55/55/4r3k1/55/55/55/5K4/55/55/55 w - - -";
  const rookGame = { startFen: `${rookBoard} 64 124` };
  const rookLine = [];
  for (let ply = 0; ply < 36; ply++) {
    const lines = await go(rookGame, "depth 1", rookLine);
    const mateIn = Math.ceil((36 - ply) / 2) * (ply % 2 ? 1 : -1);
    assert.match(lines.at(-2), new RegExp(`score mate ${mateIn}\\b`));
    const move = lines.at(-1).match(/^bestmove ([a-j]\d+[a-j]\d+)\b/)?.[1];
    assert.ok(move, lines.at(-1));
    rookLine.push(move);
  }
  const rookMate = await go(rookGame, "depth 1", rookLine);
  assert.equal(rookMate.at(-1), "bestmove (none)");
  assert.match(rookMate.at(-2), /depth 0 score mate 0/);
  const rookDraw = await go({ startFen: `${rookBoard} 65 124` }, "depth 1", []);
  assert.match(rookDraw.at(-2), /score cp 0\b/);

  // The rook in game 1740 can force a knight capture on ply 99. That
  // capture can reset the clock on halfmove 100, but starting one later draws.
  const rookKnightBoard = "55/55/55/1n8/7k2/5K4/55/55/6R3/55 w - - -";
  const rookKnightWin = { startFen: `${rookKnightBoard} 1 91` };
  const rookKnightLine = [];
  for (let ply = 0; ply < 129; ply++) {
    const lines = await go(rookKnightWin, "depth 1", rookKnightLine);
    if (ply < 98) {
      assert.match(lines.at(-2), ply % 2 ? /score cp -[1-9]\d*\b/ : /score cp [1-9]\d*\b/);
    }
    assert.notEqual(lines.at(-1), "bestmove (none)");
    rookKnightLine.push(lines.at(-1).split(" ")[1]);
  }
  assert.match((await go(rookKnightWin, "depth 1", rookKnightLine)).at(-2), /depth 0 score mate 0\b/);
  const rookKnightDraw = { startFen: `${rookKnightBoard} 2 91` };
  assert.match((await go(rookKnightDraw, "depth 1", [])).at(-2), /score cp 0\b/);

  // Game 1796 only mated against the old search's defence. The knight
  // can hold this position, even with the halfmove clock reset.
  const knightHolds = { startFen: "55/55/6k3/2R7/7n2/2K7/55/55/55/55 w - - - 0 122" };
  const provenDraw = await go(knightHolds, "depth 1", []);
  assert.match(provenDraw.at(-2), /score cp 0\b/);
  assert.ok(provenDraw.includes("info string tablebase draw"));
  const move = provenDraw.at(-1).split(" ")[1];
  const filteredDraw = await go(knightHolds, `depth 1 searchmoves ${move}`, []);
  assert.ok(!filteredDraw.includes("info string tablebase draw"));

  // A normal search can also report zero; that score is not a proof.
  const rookPawn = { startFen: "55/55/9R/55/55/55/6K3/8k1/9p/55 w - - - 0 94" };
  const unproven = await go(rookPawn, "depth 8", []);
  assert.match(unproven.at(-2), /score cp 0\b/);
  assert.ok(!unproven.includes("info string tablebase draw"));

  // A rook blocking its own king can let the knight deliver mate.
  const knightMatesRook = { startFen: "55/55/55/55/55/55/3n6/55/R9/K1k7 b - - - 99 1" };
  const knightMateAtLimit = await go(knightMatesRook, "depth 1", []);
  assert.match(knightMateAtLimit.at(-2), /score mate 1\b/);
  assert.equal(knightMateAtLimit.at(-1), "bestmove d4b3");

  // At move 112 in save.royal100, Black can get the rook in position to
  // trade for the c-pawn, even if the white king escorts it to promotion.
  await run("ucinewgame\nisready");
  const pawnRace = "55/55/55/K1P7/55/55/55/8k1/1r8/55 b - - - 2 112";
  const pawnRaceLine = [];
  for (let ply = 0; ply < 40; ply++) {
    const lines = await go({ startFen: pawnRace }, "depth 8", pawnRaceLine);
    if (lines.at(-1) === "bestmove (none)") {
      assert.match(lines.at(-2), /depth 0 score cp 0\b/);
      break;
    }
    pawnRaceLine.push(lines.at(-1).split(" ")[1]);
  }
  assert.ok(pawnRaceLine.length > 0 && pawnRaceLine.length < 40, pawnRaceLine.join(" "));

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

  // Game 14's lone pawn cannot force promotion. Play out the exact draw
  // rather than overvaluing the pawn and shuffling to the halfmove limit.
  const pawnEnding = { startFen: "55/55/55/55/55/55/4pk4/55/5K4/55 b - - - 3 87" };
  const pawnLine = [];
  while (pawnLine.length < 10) {
    const lines = await go(pawnEnding, "depth 1", pawnLine);
    assert.match(lines.at(-2), /score cp 0\b/);
    if (lines.at(-1) === "bestmove (none)") break;
    pawnLine.push(lines.at(-1).split(" ")[1]);
  }
  assert.ok(pawnLine.length < 10, pawnLine.join(" "));

  // Black must have time for White's next pawn move. A triple push on the
  // 100th halfmove resets the clock and still wins.
  const startingPawn = "55/55/55/55/55/55/55/55/3KP5/9k";
  for (const [halfMoves, score] of [[98, /score cp -[1-9]\d*\b/], [99, /score cp 0\b/]]) {
    const lines = await go({ startFen: `${startingPawn} b - - - ${halfMoves} 1` }, "depth 1", []);
    assert.match(lines.at(-2), score);
  }
  const triplePush = await go({ startFen: `${startingPawn} w - - - 99 1` }, "depth 1", []);
  assert.match(triplePush.at(-2), /score cp [1-9]\d*\b/);
  assert.equal(triplePush.at(-1), "bestmove e2e5");

  // Self-play game 996 shuffled for 100 plies with a prince against a bare king.
  // Both royals have the same moves here, even with coronation rights.
  for (const [royal, rights] of [["t", "-"], ["s", "s"]]) {
    const start = `2${royal}7/55/55/55/55/55/55/4k5/6K3/55 w - ${rights} -`;
    const startFen = `${start} 74 106`;
    const line = [];
    for (let ply = 0; ply < 26; ply++) {
      const lines = await go({startFen}, "depth 1", line);
      const mateIn = Math.ceil((26 - ply) / 2) * (ply % 2 ? 1 : -1);
      assert.match(lines.at(-2), new RegExp(`score mate ${mateIn}\\b`));
      const move = lines.at(-1).match(/^bestmove ([a-j]\d+[a-j]\d+)\b/)?.[1];
      assert.ok(move, lines.at(-1));
      line.push(move);
    }
    const mate = await go({startFen}, "depth 1", line);
    assert.match(mate.at(-2), /score mate 0\b/);
    assert.equal(mate.at(-1), "bestmove (none)");
    const beyondLimit = await go({startFen: `${start} 75 106`}, "depth 1", []);
    assert.match(beyondLimit.at(-2), /score cp 0\b/);
  }

  // Game 46 needs 63 plies with correct defence. A short timed search can
  // fall back while the table is being built; the next search can finish it.
  const bishopKnightBoard = "55/55/8k1/6KN2/55/55/2B7/55/55/55 w - - -";
  const bishopKnight = { startFen: `${bishopKnightBoard} 37 104` };
  const timed = await go(bishopKnight, "depth 1 movetime 20", []);
  assert.ok(timed.some(line => /score cp\b/.test(line)), timed.join("\n"));
  const bishopKnightLine = [];
  for (let ply = 0; ply < 63; ply++) {
    const lines = await go(bishopKnight, "depth 1", bishopKnightLine);
    const mateIn = Math.ceil((63 - ply) / 2) * (ply % 2 ? -1 : 1);
    assert.match(lines.at(-2), new RegExp(`score mate ${mateIn}\\b`));
    bishopKnightLine.push(lines.at(-1).split(" ")[1]);
  }
  const bishopKnightMate = await go(bishopKnight, "depth 1", bishopKnightLine);
  assert.match(bishopKnightMate.at(-2), /depth 0 score mate 0\b/);
  assert.equal(bishopKnightMate.at(-1), "bestmove (none)");
  const bishopKnightDraw = await go({ startFen: `${bishopKnightBoard} 38 104` }, "depth 1", []);
  assert.match(bishopKnightDraw.at(-2), /score cp 0\b/);
  const looseBishop = { startFen: "9k/8B1/55/55/55/55/55/1K8/55/N9 b - - - 0 1" };
  const bishopCapture = await go(looseBishop, "depth 1", []);
  assert.match(bishopCapture.at(-2), /score cp 0\b/);
  assert.equal(bishopCapture.at(-1), "bestmove j10i9");

  // Game 1737 ran out the clock with opposite-coloured bishops. White
  // needs exactly 30 plies against best defence, including Black's first move.
  const twoBishopBoard = "55/55/55/55/3B6/55/2K7/5k4/55/9B b - - -";
  const twoBishopWin = { startFen: `${twoBishopBoard} 70 105` };
  const twoBishopLine = [];
  for (let ply = 0; ply < 30; ply++) {
    const lines = await go(twoBishopWin, "depth 1", twoBishopLine);
    const mateIn = Math.ceil((30 - ply) / 2) * (ply % 2 ? 1 : -1);
    assert.match(lines.at(-2), new RegExp(`score mate ${mateIn}\\b`));
    twoBishopLine.push(lines.at(-1).split(" ")[1]);
  }
  assert.match((await go(twoBishopWin, "depth 1", twoBishopLine)).at(-2), /depth 0 score mate 0\b/);
  const twoBishopDraw = { startFen: `${twoBishopBoard} 71 105` };
  assert.match((await go(twoBishopDraw, "depth 1", [])).at(-2), /score cp 0\b/);
  const looseSecondBishop = { startFen: "9k/8B1/55/55/55/55/55/55/1KB7/55 b - - - 0 1" };
  const takeBishop = await go(looseSecondBishop, "depth 1", []);
  assert.match(takeBishop.at(-2), /score cp 0\b/);
  assert.equal(takeBishop.at(-1), "bestmove j10i9");

  // Game 278 is drawn with correct defence even though two knights can mate.
  const twoKnights = { startFen: "55/5K2k1/55/5N4/5N4/55/55/55/55/55 b - - - 0 107" };
  assert.match((await go(twoKnights, "depth 1", [])).at(-2), /score cp 0\b/);
  const looseKnight = { startFen: "55/9k/8N1/55/55/55/55/55/3N6/K9 b - - - 0 1" };
  const knightCapture = await go(looseKnight, "depth 1", []);
  assert.match(knightCapture.at(-2), /score cp 0\b/);
  assert.equal(knightCapture.at(-1), "bestmove j9i8");
  const twoKnightMate = { startFen: "55/55/55/55/55/55/3N6/2N7/2K7/k9 w - - - 99 1" };
  const mateAtLimit = await go(twoKnightMate, "depth 1", []);
  assert.match(mateAtLimit.at(-2), /score mate 1\b/);
  assert.equal(mateAtLimit.at(-1), "bestmove d4b3");
  assert.match((await go(twoKnightMate, "depth 1", ["d4b3"])).at(-2), /depth 0 score mate 0\b/);

  // Black's opposite-coloured bishops from game 54 need to drive the king
  // out of the centre before the 50-move limit.
  await run("ucinewgame\nisready");
  const bishops = {startFen: "55/55/55/7b2/9k/55/9K/4b5/55/55 w - - - 0 108"};
  const bishopLine = [];
  for (let ply = 0; ply < 100; ply++) {
    const lines = await go(bishops, "depth 8", bishopLine);
    if (lines.at(-1) === "bestmove (none)") {
      assert.match(lines.at(-2), /score mate 0\b/);
      break;
    }
    bishopLine.push(lines.at(-1).split(" ")[1]);
  }
  assert.ok(bishopLine.length > 0 && bishopLine.length < 100 && bishopLine.length % 2 === 0,
            bishopLine.join(" "));

  // In game 818, Black's prince and bishop can defeat the rook instead of
  // shuffling. Neither side has a queen, so coronation cannot intervene.
  await run("ucinewgame\nisready");
  const princeVsRook = { startFen: "55/2R7/4k5/55/3bt5/55/55/55/8K1/55 w - - - 0 96" };
  const princeLine = [];
  for (let ply = 0; ply < 100; ply++) {
    const lines = await go(princeVsRook, "depth 8", princeLine);
    if (lines.at(-1) === "bestmove (none)") {
      assert.match(lines.at(-2), /score mate 0\b/);
      break;
    }
    princeLine.push(lines.at(-1).split(" ")[1]);
  }
  assert.ok(princeLine.length > 0 && princeLine.length < 100 && princeLine.length % 2 === 0,
            princeLine.join(" "));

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

  // Game 220 shuffled a queen against a rook and pawn. Keep quiet check
  // evasions in the search so it can see how to convert the advantage.
  await run("ucinewgame\nisready");
  const queenVsRook = { startFen: "55/55/55/55/5K1P2/7q2/5R4/3k6/55/55 b - - - 9 100" };
  const conversion = [];
  for (let ply = 0; ply < 100; ply++) {
    const lines = await go(queenVsRook, "depth 8", conversion);
    if (lines.at(-1) === "bestmove (none)") {
      assert.match(lines.at(-2), /score mate 0\b/);
      break;
    }
    conversion.push(lines.at(-1).split(" ")[1]);
  }
  assert.ok(conversion.length < 100 && conversion.length % 2 === 1, conversion.join(" "));

  // In game 252, White can avoid the queen's perpetual and convert the win.
  await run("ucinewgame\nisready");
  const perpetual = { startFen: "1k3r1q2/5p2pp/p3n2p2/1N8/6P3/1P2NQPP1P/55/55/8P1/3R4K1 b - - - 0 47" };
  const escape = [];
  for (let ply = 0; ply < 150; ply++) {
    const lines = await go(perpetual, "depth 8", escape);
    if (lines.at(-1) === "bestmove (none)") {
      assert.match(lines.at(-2), /score mate 0\b/);
      break;
    }
    escape.push(lines.at(-1).split(" ")[1]);
  }
  assert.ok(escape.length > 0 && escape.length < 150 && escape.length % 2 === 0, escape.join(" "));

  // In game 13, Black takes the knight and the kings can break the pawn
  // blockade instead of shuffling.
  await run("ucinewgame\nisready");
  const blockadeEnding = { startFen: "55/55/55/1p5N2/pP5k2/P9/7K2/55/55/55 b - - - 0 93" };
  const kingApproach = [];
  for (let ply = 0; ply < 100; ply++) {
    const lines = await go(blockadeEnding, "depth 8", kingApproach);
    if (lines.at(-1) === "bestmove (none)") {
      assert.match(lines.at(-2), /score mate 0\b/);
      break;
    }
    kingApproach.push(lines.at(-1).split(" ")[1]);
  }
  assert.ok(kingApproach.length > 0 && kingApproach.length < 100, kingApproach.join(" "));

  // The queen in game 371 can drive the king to the edge and win the knight.
  await run("ucinewgame\nisready");
  const queenVsKnight = { startFen: "55/55/55/55/7K2/6N3/55/3q6/k9/55 w - - - 0 109" };
  const queenChase = [];
  for (let ply = 0; ply < 100; ply++) {
    const lines = await go(queenVsKnight, "depth 8", queenChase);
    if (lines.at(-1) === "bestmove (none)") {
      assert.match(lines.at(-2), /depth 0 score mate 0\b/);
      break;
    }
    queenChase.push(lines.at(-1).split(" ")[1]);
  }
  assert.ok(queenChase.length > 0 && queenChase.length < 100 && queenChase.length % 2 === 0,
            queenChase.join(" "));

  // In loop game 204, White has a mating net with rook and knight against rook.
  // The depth-eight search should finish the game instead of shuffling.
  const rookKnightVsRook = { startFen: "k9/55/55/1K8/1N8/7r2/55/8R1/55/55 w - - - 0 79" };
  const mateNet = [];
  for (let ply = 0; ply < 20; ply++) {
    const lines = await go(rookKnightVsRook, "depth 8", mateNet);
    if (lines.at(-1) === "bestmove (none)") {
      assert.match(lines.at(-2), /depth 0 score mate 0\b/);
      break;
    }
    mateNet.push(lines.at(-1).split(" ")[1]);
  }
  assert.equal(mateNet[0], "b7b8");
  assert.ok(mateNet.length < 20 && mateNet.length % 2 === 1, mateNet.join(" "));

  for (const startFen of [
    // A minor helps the rook confine the king even when Black still has a pawn (games 42 and 400).
    "2B7/55/55/55/1R8/55/2K6p/8b1/9k/55 b - - - 0 127",
    "3R6/1kr7/55/3K6/p1N7/55/55/55/55/55 w - - - 0 82",
    // White can escape the checks and convert the extra queen (game 1273).
    "Q9/55/2Q7/55/3k6/55/6K3/55/55/q9 b - - - 0 90",
  ]) {
    await run("ucinewgame\nisready");
    const line = [];
    for (let ply = 0; ply < 100; ply++) {
      const lines = await go({ startFen }, "depth 8", line);
      if (lines.at(-1) === "bestmove (none)") {
        assert.match(lines.at(-2), /depth 0 score mate 0\b/);
        break;
      }
      line.push(lines.at(-1).split(" ")[1]);
    }
    const whiteMates = line.length % 2 === Number(startFen.split(" ")[1] === "w");
    assert.ok(line.length > 0 && line.length < 100 && whiteMates, line.join(" "));
  }

  // In game 609 the defending king can hold j10: the bishop cannot attack
  // that corner or protect the pawn when it promotes there.
  const wrongBishop = { startFen: "8k1/9P/6K3/7B2/55/55/55/55/55/55 b - - - 0 106" };
  for (const actions of [[], ["i10i9"], ["i10i9", "g8g9", "i9j10"]]) {
    assert.match((await go(wrongBishop, "depth 1", actions)).at(-2), /score cp 0\b/);
  }
  const rightBishop = { startFen: "9k/9P/8K1/2B7/55/55/55/55/55/55 w - - - 0 1" };
  assert.match((await go(rightBishop, "depth 1", [])).at(-2), /score mate 1\b/);

  // In game 694 the princess and king can work together to mate despite
  // the bishop. At depth eight the same position used to shuffle to a draw.
  await run("ucinewgame\nisready");
  const princessVsBishop = { startFen: "55/3K6/55/55/3s6/55/3k6/55/8B1/55 w - - - 0 80" };
  const royalLine = [];
  for (let ply = 0; ply < 100; ply++) {
    const lines = await go(princessVsBishop, "depth 8", royalLine);
    if (lines.at(-1) === "bestmove (none)") {
      assert.match(lines.at(-2), /depth 0 score mate 0\b/);
      break;
    }
    royalLine.push(lines.at(-1).split(" ")[1]);
  }
  assert.ok(royalLine.length > 0 && royalLine.length < 100 && royalLine.length % 2 === 0,
            royalLine.join(" "));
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
