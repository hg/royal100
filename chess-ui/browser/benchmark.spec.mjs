import { test } from "@playwright/test";
import {live as positions} from "../../bench/positions.mjs";

test("release search benchmark",async ({page})=>{
  test.skip(!process.env.BENCH);
  test.setTimeout(90000);
  const mode=process.env.ROYAL100_WASM_MODE || "auto";
  await page.addInitScript(mode=>{window.__ROYAL100_WASM_MODE=mode},mode);
  await page.goto("/?play=offline");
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
    },window.__ROYAL100_WASM_MODE==="single"?1:2);
    await engine.newGame({moveTime:1});
    for(let round=0;round<8;round++) for(const [i,[fen,actions]] of positions.entries()) {
      const input={position:{fen},actions:[...actions]};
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
    return series[3];
  }));
});
