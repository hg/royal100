import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { fens } from "../src/utils/consts.ts";
import fixtures from "../test/data/coronation-rules.json" with { type: "json" };

export function native(...args) {
  const child = spawn(fileURLToPath(new URL("../../engine/royal100", import.meta.url)), args, {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  return {
    async next(command) {
      if (command) child.stdin.write(command + "\n");
      const {value, done} = await lines.next();
      assert.ok(!done, "worker exited");
      return value;
    },
    close() { child.stdin.end(); },
  };
}

export async function vectors(compare) {
  const worker = native("--rules");
  let count = 0;
  async function send(request) {
    const line = typeof request === "string" ? request : JSON.stringify({id: String(++count), ...request});
    const response = JSON.parse(await worker.next(line));
    if (compare) assert.deepEqual(await compare(line), response, line);
    return response;
  }
  async function verify(position) {
    const reply = await send({op:"verify",position});
    assert.ok(reply.state, JSON.stringify({position,reply}));
    return reply.state;
  }
  async function apply(position,action) {
    const reply = await send({op:"apply",position,action});
    assert.ok(reply.state, JSON.stringify({position,action,reply}));
    const {fen,pending,legal} = reply.state;
    assert.deepEqual((await verify({fen,pending})).legal.sort(), [...legal].sort());
    return reply.state;
  }
  try {
    assert.equal(JSON.parse(await worker.next()).ready,true);
    const uci = native();
    try {
      assert.equal(await uci.next("position startpos\nfen"), "fen: " + fens.start);
    } finally { uci.close(); }
    assert.equal((await verify({fen:fens.start})).fen,fens.start);
    for (const f of fixtures) {
      const start = {fen:f.startFen};
      assert.equal((await verify(start)).legal.includes(f.capture), f.legal, f.name);
      if (!f.legal) continue;
      const captured = await apply(start,f.capture);
      assert.equal(captured.fen,f.captureFen);
      assert.equal(!!captured.pending,f.pending);
      if (!f.pending) continue;
      assert.deepEqual(captured.legal,["accept","decline"]);
      assert.equal(captured.result,null);
      assert.equal((await send({op:"inspect",position:{...captured,fen:f.startFen}})).code,"invalid_position");
      for (const choice of captured.legal) {
        const result = await apply(captured,choice);
        const expected = f[choice];
        if (!expected) continue;
        assert.equal(result.fen,expected.fen);
        assert.deepEqual(result.result,expected.result);
        if (expected.legalMoves) assert.deepEqual(result.legal.sort(),[...expected.legalMoves].sort());
        if (expected.reply) assert.equal((await apply(result,expected.reply)).fen,expected.afterReplyFen);
      }
    }
    for (const half of [99,100]) {
      for (const [board,reason] of [
        ["9k/55/55/55/55/55/55/55/55/K9","InsufficientMaterial"],
        ["9k/55/55/55/55/55/55/55/1n8/K9","InsufficientMaterial"],
        ["n8k/55/55/55/55/55/55/55/1N8/K9",half===100?"FiftyMoves":undefined],
        ["9k/55/55/55/55/55/55/1q8/55/K9","Stalemate"],
        ["9k/55/55/55/55/55/55/2k7/1q8/K9".replace("9k","55"),"Mate"],
        ["r1bs11t1nr/pppppk1ppp/11n111p111/55/55/55/111p111111/11N1q11PP1/PP111RP11P/111111KBNR","Mate"],
      ]) {
        const state = await verify({fen:`${board} w - - - ${half} 1`});
        assert.equal(state.result?.reason,reason,board);
        assert.equal(!state.legal.length,!!reason);
      }
    }
    const lastCapture = {fen:"9k/55/55/55/55/55/55/55/1r8/K9 w - - - 0 1"};
    const bareKings = await apply(lastCapture,"a1b2");
    assert.deepEqual(bareKings.result,{state:"Draw",reason:"InsufficientMaterial"});
    assert.deepEqual(bareKings.legal,[]);
    const action = "j10i10";
    const position = {fen:bareKings.fen};
    assert.equal((await send({op:"apply",position,action})).code,"illegal_action");
    const replayKings = {op:"replay",position,actions:[action]};
    assert.equal((await send(replayKings)).code,"illegal_action");
    const savedKings = await send({...replayKings,allowPastInsufficientMaterial:true});
    assert.deepEqual(savedKings.states.at(-1).result,bareKings.result);
    assert.equal((await send({...replayKings,actions:["j10a1"],allowPastInsufficientMaterial:true})).code,"illegal_action");

    const promotion = {fen:"1q7k/P9/9s/55/55/55/55/55/55/K9 w - s - 0 1"};
    assert.equal((await send({op:"apply",position:promotion,action:"a9b10"})).code,"illegal_action");
    assert.ok((await apply(promotion,"a9b10n")).pending);
    await apply({fen:"k9/55/55/55/55/55/55/55/55/3K3R2 w H - - 0 1"},"d1h1");
    const push = await apply({fen:"9k/55/55/55/55/1p8/55/55/P9/K9 w - - - 0 1"},"a2a5");
    assert.equal((await apply(push,"b5a4")).record.captured,"P");
    for (const fen of [fens.start+" extra", fens.start.replace("55","56"), fens.start.replace("KQ","BB")])
      assert.equal((await send({op:"inspect",position:{fen}})).code,"invalid_position");
    assert.equal((await send("{} garbage")).code,"invalid_request");
    const repeat = ["b1c3","b10c8","c3b1","c8b10"];
    const replay = {op:"replay",position:{fen:fens.start},actions:[...repeat,...repeat]};
    assert.ok((await send(replay)).states.at(-1).legal.length);
    replay.actions.push("a2k3");
    assert.equal((await send(replay)).index,8);
    return count;
  } finally { worker.close(); }
}

if (import.meta.main) console.log(await vectors(), "rules requests passed");
