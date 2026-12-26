import { test } from "@playwright/test";
import {readFileSync} from "node:fs";
import {fens} from "../src/utils/consts.ts";
import fixtures from "../test/data/coronation-rules.json" with {type:"json"};

test("two-thread release search benchmark",async ({page})=>{
  test.skip(!process.env.BENCH);
  test.setTimeout(90000);
  const {moves}=JSON.parse(readFileSync("test/data/coronation-timeout.royal100"));
  await page.goto("/?play=offline");
  const positions=[[fens.start], [moves[19].fen], [moves[53].fen,"j1c1"], [fixtures[4].startFen,"j2j8"]];
  const runs=await page.evaluate(async positions=>{
    const {Engine,offlineWorker}=await import("/src/game/engine.ts");
    const samples=positions.map(()=>[]);
    let totals;
    const engine=new Engine({used:false},async()=>{
      const worker=await offlineWorker();
      const listen=worker.addMessageListener;
      worker.addMessageListener=receive=>listen(line=>{
        const m=/info string completed (\d+) nodes (\d+) ms (\d+)/.exec(line);
        if (m) {
          totals.depth??=+m[1];
          totals.nodes+=+m[2];
          totals.ms+=+m[3];
        }
        receive(line);
      });
      return worker;
    },2);
    await engine.newGame({moveTime:1});
    for(let round=0;round<7;round++) for(const [i,[fen,capture]] of positions.entries()) {
      const input={position:{fen:fen.replace(/\s+/g," ")},actions:capture?[capture]:[]};
      const states=await engine.replay(input,()=>true);
      if(!states) throw Error(fen);
       totals={nodes:0,ms:0};
       const deadline=performance.now()+1000;
      const answer=await engine.search(!!states.at(-1).pending,deadline);
      if(answer.choice) {
        input.actions.push(answer.choice);
        const resolved=await engine.replay(input,()=>true);
        if (!resolved.at(-1).result) await engine.search(false,deadline);
      }
       if(!totals.ms)throw Error("Missing search exit statistics");
       if(round) samples[i].push([totals.depth,totals.nodes/totals.ms/1000]);
    }
    engine.quit();
    return samples;
  },positions);
  for(const run of runs) console.log([0,1].map(i=>{
    const series=run.map(r=>r[i]).sort((a,b)=>a-b);
    return (series[2]+series[3])/2;
  }));
});
