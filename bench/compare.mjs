// node bench/compare.mjs reference candidate [threads] [speed|journal|rules|endings|all]
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {connect, normalized, random, side960} from "./engine.mjs";
import {endings, start, throughput} from "./positions.mjs";

const [reference,candidate,count="1",part="all"]=process.argv.slice(2);
const paths=[reference,candidate];
const threads=Number(count);
const best=/^best(?:move|choice) /;
const log=value=>console.log(JSON.stringify(value));
const sorted=values=>values.toSorted((a,b)=>a-b);
const median=values=>sorted(values)[Math.floor(values.length/2)];
const order=i=>i%2?[1,0]:[0,1];
const elapsed=async work=>{
  const begin=performance.now();
  const result=await work();
  return [performance.now()-begin,result];
};
async function pair(work,rules=false) {
  const engines=[];
  try {
    for(const path of paths) {
      const [startup,engine]=await elapsed(()=>connect(path,threads,rules));
      engines.push(engine);
      log({path,threads,rules,startup});
    }
    await work(engines);
  } finally {
    for(const e of engines)await e.close();
  }
}

// Take one game per opening pair. Replay the prefixes so repetitions and
// the pending coronation at action 35 retain their original context.
function journalRoots() {
  const url=new URL("../plan/rust-matches/royal-10-threaded.jsonl",import.meta.url);
  const games=readFileSync(url,"utf8").trim().split("\n").slice(1).map(JSON.parse);
  return games.filter((_,i)=>i%2===0).flatMap(({fen,actions})=>
    [6,35,65].map(n=>[fen,actions.slice(0,n)]));
}

async function speed(engines,roots=throughput,movetime=1000,rounds=8) {
  const samples=roots.map(()=>[[],[]]);
  for(let round=0;round<rounds;round++) {
    for(const [i,[fen,moves]] of roots.entries()) {
      for(const side of order(round+i)) {
        const engine=engines[side];
        const root=(await engine.install(fen,moves)).at(-1);
        assert.ok(!root.result && root.fen.split(" ")[0].replace(/[^a-z]/gi,"").length>=6);
        const [wall,lines]=await elapsed(()=>engine.command(`go movetime ${movetime}`,best));
        assert.ok(root.legal.includes(lines.at(-1).split(" ")[1]),lines.at(-1));
        const exit=lines.find(l=>l.startsWith("info string completed"));
        const [,depth,nodes,ms]=exit.match(/completed (\d+) nodes (\d+) ms (\d+)/).map(Number);
        assert.ok(nodes>0 && ms>0);
        log({round,i,side,depth,nodes,ms,wall,answer:lines.at(-1)});
        if(round)samples[i][side].push(nodes/ms);
      }
    }
  }
  const medians=samples.map(row=>row.map(median));
  const ratios=medians.map(([a,b])=>b/a);
  log({medians,ratios,geomean:ratios.reduce((a,b)=>a*b,1)**(1/ratios.length)});
}

async function latency(engines,worker) {
  const rng=random(424242);
  const inputs=[];
  for(let game=0;inputs.length<1100;game++) {
    const fen=game%3 ? start :
      `${side960(rng)}/pppppppppp/55/55/55/55/55/55/PPPPPPPPPP/${side960(rng).toUpperCase()} w KQkq Ss - 0 1`;
    let {state}=await engines[0].request({op:"inspect",position:{fen}});
    for(let ply=0;!state.result && ply<300 && inputs.length<1100;ply++) {
      const position={fen:state.fen,pending:state.pending};
      const action=state.legal.toSorted()[Math.floor(rng()*state.legal.length)];
      inputs.push({position,action});
      ({state}=await engines[0].request({op:"apply",position,action}));
    }
  }
  for(const op of ["inspect","apply"]) {
    const times=[[],[]];
    for(const [i,{position,action}] of inputs.entries()) {
      const id=String(i+1);
      const command=(worker?"":"rules ")+JSON.stringify({id,op,position,action:op==="apply"?action:undefined});
      const end=worker?/^\{/:/^rules: /;
      const states=[];
      for(const side of order(i)) {
        const [wall,lines]=await elapsed(()=>engines[side].command(command,end));
        const reply=JSON.parse(lines.at(-1).slice(worker?0:7));
        assert.equal(reply.id,id);
        states[side]=normalized(reply.state);
        if(i>=100)times[side].push(wall);
      }
      assert.deepEqual(...states);
    }
    const p95=times.map(t=>sorted(t)[949]);
    log({worker,op,p95,ratio:p95[1]/p95[0]});
  }
}

async function ending(engines,fen,expected,interrupt) {
  for(const [side,e] of engines.entries()) {
    await e.install(fen,[]);
    let spent=0;
    if(interrupt) {
      for(let i=0;i<3;i++) {
        const [ms,lines]=await elapsed(()=>e.command("go movetime 10",best));
        spent+=ms;
        log({side,fen,interrupt:i,ms,answer:lines.at(-1)});
      }
    }
    const probes=[];
    for(let i=0;i<8;i++) {
      const [ms,lines]=await elapsed(()=>e.command("go depth 1",best,120000));
      assert.ok(lines.some(l=>l.includes(`score ${expected} `)),lines.join("\n"));
      probes.push(ms);
    }
    log({side,fen,interrupt,first:probes[0],total:spent+probes[0],warm:median(probes.slice(1))});
  }
}

assert.ok(reference && candidate && ["speed","journal","rules","endings","all"].includes(part));
log({paths,threads,part,node:process.version,mode:process.env.ROYAL100_WASM_MODE});
if(part==="rules" || part==="all") {
  for(const worker of reference.endsWith(".js")?[false]:[true,false])
    await pair(engines=>latency(engines,worker),worker);
}
if(part==="speed" || part==="all")await pair(speed);
if(part==="journal")await pair(engines=>speed(engines,journalRoots(),250,4));
if(part==="endings" || part==="all") {
  await pair(async engines=>{
    for(const [side,e] of engines.entries()) {
      for(const [i,root] of throughput.entries()) {
        await e.install(...root);
        const [ms,lines]=await elapsed(()=>e.command("go depth 8",best));
        log({side,i,depth:8,ms,answer:lines.at(-1)});
      }
      await e.install(start,[]);
      const [ms,lines]=await elapsed(()=>e.command("go perft 4",/^Nodes searched:/));
      log({side,perft:4,ms,count:lines.at(-1)});
    }
  });
  for(const [fen,score] of endings)for(const interrupt of [false,true])
    await pair(engines=>ending(engines,fen,score,interrupt));
}
