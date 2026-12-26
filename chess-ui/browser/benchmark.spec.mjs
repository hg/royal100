import { test } from "@playwright/test";
import {readFileSync} from "node:fs";
import {fens} from "../src/utils/consts.ts";
import fixtures from "../test/data/coronation-rules.json" with {type:"json"};

test("two-thread release search benchmark",async ({page})=>{
  test.skip(!process.env.BENCH);
  test.setTimeout(90000);
  const {moves}=JSON.parse(readFileSync("test/data/coronation-timeout.royal100"));
  await page.goto("/");
  const positions=[[fens.start], [moves[19].fen], [moves[53].fen,"j1c1"], [fixtures[4].startFen,"j2j8"]];
  const runs=await page.evaluate(async positions=>{
    const {Engine,offlineWorker}=await import("/src/game/engine.ts");
    const samples=positions.map(()=>[]);
    let last;
    const engine=new Engine({used:false},async()=>{
      const worker=await offlineWorker();
      const listen=worker.addMessageListener;
      worker.addMessageListener=receive=>listen(line=>{
        const m=/info depth (\d+).* nodes (\d+).* nps (\d+)/.exec(line);
        if (m) last=[+m[1],+m[3]/1e6];
        receive(line);
      });
      return worker;
    },2);
    await engine.newGame({moveTime:1});
    for(let round=0;round<7;round++) for(const [i,[fen,capture]] of positions.entries()) {
      const input={position:{fen:fen.replace(/\s+/g," ")},actions:capture?[capture]:[]};
      const states=await engine.replay(input,()=>true);
      if(!states) throw Error(fen);
      const deadline=performance.now()+1000;
      const answer=await engine.search(!!states.at(-1).pending,deadline);
      const sample=last;
      if(answer.choice) {
        input.actions.push(answer.choice);
        const resolved=await engine.replay(input,()=>true);
        if (!resolved.at(-1).result) await engine.search(false,deadline);
      }
      if(round) samples[i].push(sample);
    }
    engine.quit();
    return samples;
  },positions);
  for(const run of runs) console.log([0,1].map(i=>{
    const series=run.map(r=>r[i]).sort((a,b)=>a-b);
    return (series[2]+series[3])/2;
  }));
});
