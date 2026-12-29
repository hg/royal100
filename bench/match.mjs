// node bench/match.mjs /absolute/reference /absolute/candidate [pairs] [threads] [seed]
import assert from "node:assert/strict";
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
function summary(pairs,seed) {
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
async function game(paths,threads,fen,opening,white,stats) {
  const players=[],actions=[...opening],times=[];
  try {
    for(const path of paths)players.push(await connect(path,threads));
    const replay=async()=>{
      const [a,b]=await Promise.all(players.map(p=>p.install(fen,actions)));
      assert.deepEqual(a.map(normalized),b.map(normalized));
      return a.at(-1);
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
      const record=stats[index];
      record.ms+=result.elapsed;
      record.turns++;
      if(result.elapsed>250)record.overruns++;
      if(result.timeout){record.forfeits++;score=1-index;break}
      state=result.state;
    }
    console.log(JSON.stringify({fen,opening,white,actions,times,result:state.result??"time",score}));
    return score;
  }catch(error){
    console.error(JSON.stringify({fen,actions,times,white}));
    throw error;
  }finally{for(const p of players)await p.close()}
}

if(import.meta.main){
  const [a,b,count="400",threadCount="1",seedText="100960"]=process.argv.slice(2);
  const threads=Number(threadCount),seed=Number(seedText);
  assert.ok(a&&b&&Number.isSafeInteger(+count)&&+count>0&&Number.isSafeInteger(threads)&&threads>0);
  const rng=random(seed);
  const pairs=[];
  const stats=[0,1].map(()=>({turns:0,overruns:0,forfeits:0,ms:0}));
  console.log(JSON.stringify({a,b,seed,threads,count,cache:"fresh per game"}));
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
    for(const white of [0,1])pair.push(await game([a,b],threads,fen,opening,white,stats));
    pairs.push(pair);
    console.log(JSON.stringify({pairs:pairs.length,...summary(pairs,seed),stats}));
  }
}
