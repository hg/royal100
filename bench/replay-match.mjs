// Recheck a finished journal against any protocol-1 rules worker. The
// original search binaries and the original timing environment aren't needed.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {connect} from "./engine.mjs";
import {summary} from "./match.mjs";

export async function verifyGame(request,game,limit) {
  const {fen,opening,actions,times,white,result}=game;
  assert.deepEqual(actions.slice(0,opening.length),opening);
  let {state}=await request({op:"inspect",position:{fen}});
  let turn=0;
  for(const [i,action] of actions.entries()){
    assert.ok(state.legal.includes(action),`${state.fen}: ${action}`);
    const player=state.turn==="white"?white:1-white;
    const position={fen:state.fen,pending:state.pending};
    ({state}=await request({op:"apply",position,action}));
    assert.equal(state.record.action,action);
    if(i<opening.length)continue;
    // Charge the decision and its board reply to a single turn.
    if(!state.result && ["accept","decline"].includes(action))continue;
    const [engine,elapsed]=times[turn++];
    assert.equal(engine,player);
    assert.ok(elapsed>=0 && elapsed<=limit);
  }
  let score;
  if(result==="time"){
    assert.equal(state.result,null);
    const [engine,elapsed]=times[turn++];
    assert.equal(engine,state.turn==="white"?white:1-white);
    assert.ok(elapsed>limit);
    score=1-engine;
  }else{
    assert.deepEqual(state.result,result);
    score=result.state==="Draw" ? 0.5 : result.side==="white" ? white : 1-white;
  }
  assert.equal(turn,times.length);
  assert.equal(game.score,score);
  return score;
}

if(import.meta.main){
  const [file,worker="engine/royal100"]=process.argv.slice(2);
  const [header,...games]=readFileSync(file,"utf8").trimEnd().split("\n").map(line=>JSON.parse(line));
  assert.equal(games.length,2*Number(header.count));
  const engine=await connect(worker,1,true);
  const pairs=[];
  try {
    for(let i=0;i<games.length;i+=2){
      const first=games[i],second=games[i+1];
      assert.deepEqual([first.white,second.white],[0,1]);
      assert.equal(first.fen,second.fen);
      assert.deepEqual(first.opening,second.opening);
      const pair=[];
      for(const game of [first,second])
        pair.push(await verifyGame(engine.request,game,header.movetime+header.grace));
      pairs.push(pair);
    }
  }finally{await engine.close()}
  console.log(JSON.stringify({threads:header.threads,pairs,...summary(pairs,header.seed)}));
}
