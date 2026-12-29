// node bench/match.mjs /absolute/reference /absolute/candidate [pairs] [threads] [seed] [journal]
import assert from "node:assert/strict";
import {appendFileSync,existsSync,readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {connect,normalized,random,side960} from "./engine.mjs";
import {start} from "./positions.mjs";

// Only search calls consume this clock. A decision and its board move share
// both the 250 ms budget and the single 25 ms adjudication grace period.
export async function turn(state, search, apply, now=()=>performance.now()) {
  let elapsed=0;
  const ask=async()=>{
    const remaining=Math.floor(250-elapsed);
    if(remaining<1) return [state.legal[0]];
    const begin=now();
    const answer=await search(remaining,275-elapsed);
    elapsed+=now()-begin;
    return answer;
  };
  const [action,reply]=await ask();
  if(elapsed>275 || !action) return {elapsed,timeout:true};
  const choice=!!state.pending;
  assert.ok(state.legal.includes(action),`Illegal ${action} in ${state.fen}`);
  state=await apply(action);
  if(choice && !state.result) {
    const [move]=reply?[reply]:await ask();
    if(elapsed>275 || !move) return {elapsed,timeout:true};
    assert.ok(state.legal.includes(move),`Illegal reply ${move} in ${state.fen}`);
    state=await apply(move);
  }
  return {elapsed,state,timeout:false};
}

async function timed(engine,ms,deadline) {
  let timer,late=false;
  try {
    timer=setTimeout(()=>{late=true;engine.write("stop")},Math.ceil(deadline));
    const line=(await engine.command(`go movetime ${ms}`,/^best(?:move|choice) /,Math.ceil(deadline)+5000)).at(-1);
    if(late)return [];
    const match=/^bestchoice (accept|decline)(?: reply (\S+))?$/.exec(line) ||
      /^bestmove (\S+)(?: ponder \S+)?$/.exec(line);
    assert.ok(match,line);
    return match.slice(1);
  } finally {clearTimeout(timer)}
}
export function summary(pairs,seed) {
  const games=pairs.flat();
  const score=games.reduce((a,b)=>a+b,0)/games.length;
  const rng=random(seed);
  const samples=Array.from({length:10000},()=>{
    let total=0;
    for(let i=0;i<pairs.length;++i){
      const [a,b]=pairs[Math.floor(rng()*pairs.length)];
      total+=a+b;
    }
    return total/games.length;
  }).sort((a,b)=>a-b);
  return {wins:games.filter(x=>x===1).length,draws:games.filter(x=>x===.5).length,
    losses:games.filter(x=>x===0).length,score,ci95:[samples[249],samples[9749]]};
}
async function game(paths,threads,fen,opening,white) {
  const players=[],actions=[...opening],times=[];
  try {
    for(const path of paths)players.push(await connect(path,threads));
    let checkpoint=fen,offset=0;
    const replay=async()=>{
      const [a,b]=await Promise.all(players.map(p=>p.install(checkpoint,actions.slice(offset))));
      assert.deepEqual(a.map(normalized),b.map(normalized));
      const last=a.at(-1);
      // As in the UI, retain the position BEFORE the last irreversible
      // move, so a pending capture can still be reconstructed. This keeps
      // even very long games inside the 512-action replay limit.
      if(a.length>1 && !last.halfMoves && !["accept","decline"].includes(actions.at(-1))) {
        checkpoint=a.at(-2).fen;
        offset=actions.length-1;
      }
      return last;
    };
    let state=await replay();
    let score;
    for(;;){
      if(state.result){
        score=state.result.state==="Draw"?.5:Number((state.result.side==="white")===(white===1));
        break;
      }
      const index=state.turn==="white"?white:1-white;
      const result=await turn(state,(ms,deadline)=>timed(players[index],ms,deadline),async a=>{
        actions.push(a);
        return replay();
      });
      times.push([index,result.elapsed]);
      if(result.timeout){score=1-index;break}
      state=result.state;
    }
    return {fen,opening,white,actions,times,result:state.result??"time",score};
  }catch(error){
    console.error(JSON.stringify({fen,actions,times,white}));
    throw error;
  }finally{for(const p of players)await p.close()}
}

// Append only completed games. On restart, regenerate every opening to
// preserve RNG state and verify the journal belongs to this exact run.
export function journal(path,config) {
  const write=value=>appendFileSync(path,JSON.stringify(value)+"\n");
  let previous=[];
  if(path && existsSync(path)) {
    const text=readFileSync(path,"utf8");
    assert.ok(text.endsWith("\n"),"Incomplete match journal");
    const [header,...games]=text.trimEnd().split("\n").map(line=>JSON.parse(line));
    assert.deepEqual(header,config,"Different engines or match configuration");
    previous=games;
  } else if(path)write(config);
  let cursor=0;
  return async(fen,opening,white,play)=>{
    const saved=previous[cursor++];
    if(saved){
      assert.deepEqual([saved.fen,saved.opening,saved.white],[fen,opening,white]);
      return saved;
    }
    const result=await play();
    if(path)write(result);
    return result;
  };
}

if(import.meta.main){
  const [a,b,count="400",threadCount="1",seedText="100960",file]=process.argv.slice(2);
  const threads=Number(threadCount),seed=Number(seedText);
  assert.ok(a&&b&&Number.isSafeInteger(+count)&&+count>0&&Number.isSafeInteger(threads)&&threads>0);
  const rng=random(seed);
  const pairs=[];
  const stats=[0,1].map(()=>({turns:0,overruns:0,forfeits:0,ms:0}));
  const config={a,b,seed,threads,count,cache:"fresh per game",movetime:250,grace:25};
  if(file) {
    assert.ok(![a,b].some(path=>path.endsWith(".js")),"Journals require native binaries");
    config.sha256=[a,b].map(path=>createHash("sha256").update(readFileSync(path)).digest("hex"));
  }
  const record=journal(file,config);
  console.log(JSON.stringify(config));
  for(let i=0;i<Number(count);i++){
    const fen=i%2?`${side960(rng)}/pppppppppp/55/55/55/55/55/55/PPPPPPPPPP/${side960(rng).toUpperCase()} w KQkq Ss - 0 1`:start;
    const opening=[];
    if(i%2===0){
      const generator=await connect(a);
      try {
        for(let j=0;j<6;j++){
          const {legal}= (await generator.install(fen,opening)).at(-1);
          opening.push(legal.toSorted()[Math.floor(rng()*legal.length)]);
        }
      }finally{await generator.close()}
    }
    const pair=[];
    for(const white of [0,1]){
      const result=await record(fen,opening,white,()=>game([a,b],threads,fen,opening,white));
      console.log(JSON.stringify(result));
      for(const [index,elapsed] of result.times){
        stats[index].ms+=elapsed;
        stats[index].turns++;
        if(elapsed>250)stats[index].overruns++;
      }
      if(result.result==="time")stats[result.times.at(-1)[0]].forfeits++;
      pair.push(result.score);
    }
    pairs.push(pair);
    console.log(JSON.stringify({pairs:pairs.length,...summary(pairs,seed),stats}));
  }
}
