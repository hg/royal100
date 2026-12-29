import {expect,test} from "@playwright/test";
import {resolve} from "node:path";
import {throughput} from "../../bench/positions.mjs";

async function start(page,mode,threads,reference) {
  if(reference) {
    for(const name of ["royal100.js","royal100.wasm"]) {
      await page.route(`**/baseline/${name}`,route=>route.fulfill({
        path:resolve(reference,name),
        headers:{"Cross-Origin-Embedder-Policy":"require-corp"},
      }));
    }
  }
  await page.goto("/?play=offline");
  page.on("pageerror",error=>console.error(error));
  page.on("requestfailed",r=>console.error(r.url(),r.failure()));
  await page.addScriptTag({url:reference?"/baseline/royal100.js":"/engine/royal100.js"});
  const info=await page.evaluate(async({mode,threads,legacy})=>{
    const begin=performance.now();
    const worker=await Royal100(legacy?{}:{mode,threads});
    const query=(command,end)=>new Promise((resolve,reject)=>{
      const lines=[];
      function receive(line){
        lines.push(line);
        if(/^(error|Unknown command|No such option)/.test(line))reject(Error(line));
        else if(!end.test(line))return;
        worker.removeMessageListener(receive);
        resolve(lines);
      }
      worker.addMessageListener(receive);
      for(const line of command.split("\n"))worker.postMessage(line);
    });
    await query(`setoption name Threads value ${threads}\nucinewgame\nisready`,/^readyok$/);
    const count=legacy?threads:Number((await query("threads",/^threads:/))[0].split(" ")[1]);
    window.measure=async([fen,actions])=>{
      const rpc=async request=>JSON.parse((await query("rules "+JSON.stringify(request),/^rules: /))[0].slice(7));
      const {states}=await rpc({op:"replay",id:"1",position:{fen},actions});
      if(states?.length!==actions.length+1 || states.at(-1).result ||
          !(await rpc({op:"install",id:"2",verified:"1"})).installed)throw Error(fen);
      const start=performance.now();
      const lines=await query("go movetime 1000",/^bestmove /);
      const wall=performance.now()-start;
      const exit=lines.find(l=>l.startsWith("info string completed"));
      const [,depth,nodes,ms]=exit.match(/completed (\d+) nodes (\d+) ms (\d+)/).map(Number);
      if(!ms || !nodes)throw Error(exit);
      return {depth,nodes,ms,wall};
    };
    window.finish=()=>worker.terminate();
    return {mode:legacy?"reference":worker.mode,count,startup:performance.now()-begin};
  },{mode,threads,legacy:!!reference});
  console.log(info);
  expect(info.count).toBe(threads);
  if(!reference && mode!=="auto")expect(info.mode).toBe(mode);
  return page;
}

test("release search benchmark",async ({page,context})=>{
  test.skip(!process.env.BENCH);
  test.setTimeout(120000);
  const mode=process.env.ROYAL100_WASM_MODE || "auto";
  const threads=mode==="single"?1:2;
  const reference=process.env.ROYAL100_REFERENCE_WASM;
  const pages=[await start(page,mode,threads)];
  if(reference)pages.push(await start(await context.newPage(),mode,threads,reference));
  const samples=throughput.map(()=>pages.map(()=>[]));
  for(let round=0;round<8;round++)for(const [i,root] of throughput.entries()){
    const order=pages.map((_,j)=>j);
    if((round+i)%2)order.reverse();
    for(const j of order){
      const sample=await pages[j].evaluate(root=>window.measure(root),root);
      console.log(JSON.stringify({round,i,j,...sample}));
      if(round)samples[i][j].push(sample);
    }
  }
  for(const p of pages)await p.evaluate(()=>window.finish());
  const medians=samples.map(row=>row.map(runs=>
    runs.map(({nodes,ms})=>nodes/ms).sort((a,b)=>a-b)[3]));
  const geomean=reference?medians.reduce((p,[rust,cpp])=>p*rust/cpp,1)**(1/medians.length):undefined;
  console.log(JSON.stringify({mode,threads,medians,geomean}));
});
