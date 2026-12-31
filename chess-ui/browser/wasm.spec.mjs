import {expect,test} from "@playwright/test";

test("one WASM module supports both one and multiple search threads", async ({page})=>{
  const downloads=[];
  page.on("request",r=>{if(r.url().endsWith(".wasm"))downloads.push(r.url().split("/").pop())});
  await page.goto("/?play=offline");
  await page.addScriptTag({url:"/engine/royal100.js"});
  const sizes=await page.evaluate(async()=>{
    const sizes=[];
    for(const threads of [1,4]) {
      const e=await Royal100({threads});
      const size=await new Promise(resolve=>{
        e.addMessageListener(resolve);
        e.postMessage("threads");
      });
      sizes.push(size);
      e.terminate();
    }
    return sizes;
  });
  expect(sizes).toEqual(["threads: 1","threads: 4"]);
  expect(downloads).toEqual(["royal100.wasm","royal100.wasm"]);
});

for(const failure of ["helper", "allocation"]) test(`${failure} failure cleans up at startup and preserves an idle pool`, async ({page})=>{
  if(failure==="allocation") {
    // 576 pages (36 MiB) fit three threads but force the fourth allocation to fail.
    await page.route("**/royal100.worker.js",async route=>{
      const response=await route.fetch();
      const body=(await response.text()).replace("maximum:32768","maximum:576");
      await route.fulfill({response,body});
    });
  }
  await page.goto("/?play=offline");
  await page.evaluate(failure=>{
    let attempts=0;
    window.workers=new Set();
    window.Worker=class extends Worker {
      constructor(url, options) {
        if(failure==="helper" && options?.name==="royal100-helper" && ++attempts%3===0) throw Error("helper unavailable");
        super(url,options);
        workers.add(this);
      }
      terminate(){
        workers.delete(this);
        super.terminate();
      }
    };
  },failure);
  await page.addScriptTag({url:"/engine/royal100.js"});
  await expect(page.evaluate(()=>Royal100({threads:4}))).rejects.toThrow("Pool startup failed");
  expect(await page.evaluate(()=>workers.size)).toBe(0);
  const result=await page.evaluate(async()=>{
    const e=await Royal100({threads:2});
    const lines=await new Promise(resolve=>{
      const lines=[];
      e.addMessageListener(line=>{
        if(!line.startsWith("info")) lines.push(line);
        if(line.startsWith("bestmove"))resolve(lines);
      });
      for(const cmd of ["setoption name Threads value 4","threads","go depth 2 searchmoves b1c3"])e.postMessage(cmd);
    });
    window.pool=e;
    return lines;
  });
  expect(result.slice(0,2)).toEqual(["error threads","threads: 2"]);
  expect(result[2]).toMatch(/^bestmove b1c3/);
  await expect.poll(()=>page.evaluate(()=>workers.size)).toBe(2);
  await page.evaluate(()=>pool.terminate());
  expect(await page.evaluate(()=>workers.size)).toBe(0);
});

test("128 logical CPUs respect the advertised cap and fixed-depth play uses one thread",async({page})=>{
  await page.goto("/?play=offline");
  const sizes=await page.evaluate(async()=>{
    Object.defineProperty(navigator,"hardwareConcurrency",{value:128});
    const {numCpus}=await import("/src/utils/system.ts");
    const {Engine,offlineWorker}=await import("/src/game/engine.ts");
    const sizes=[];
    for(const options of [{moveTime:1},{depth:2}]){
      let worker;
      const e=new Engine({used:false},async()=>worker=await offlineWorker(),numCpus());
      await e.newGame(options);
      sizes.push(await new Promise(resolve=>{
        worker.addMessageListener(resolve);
        worker.postMessage("threads");
      }));
      e.quit();
    }
    return sizes;
  });
  expect(sizes).toEqual(["threads: 16","threads: 1"]);
});
