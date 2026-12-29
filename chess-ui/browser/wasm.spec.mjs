import {expect,test} from "@playwright/test";

test("automatic selection loads only the chosen module and works without shared memory", async ({page})=>{
  const downloads=[];
  page.on("request",r=>{if(r.url().endsWith(".wasm"))downloads.push(r.url().split("/").pop())});
  await page.goto("/?play=offline");
  await page.addScriptTag({url:"/engine/royal100.js"});
  const modes=await page.evaluate(async()=>{
    const modes=[];
    for(const threads of [1,4,128]) {
      if(threads===128) Object.defineProperty(window,"SharedArrayBuffer",{value:undefined});
      const e=await Royal100({threads});
      modes.push(e.mode);
      const size=await new Promise(resolve=>{
        e.addMessageListener(resolve);
        e.postMessage("threads");
      });
      modes.push(size);
      e.terminate();
    }
    return modes;
  });
  expect(modes).toEqual(["single","threads: 1","threaded","threads: 4","single","threads: 1"]);
  expect(downloads).toEqual(["royal100.wasm","royal100.threaded.wasm","royal100.wasm"]);
});

test("failed initialization falls back; failed idle growth preserves the pool", async ({page})=>{
  await page.goto("/?play=offline");
  await page.evaluate(()=>{
    let attempts=0;
    window.Worker=class extends Worker {
      constructor(url, options) {
        if(options?.name==="royal100-helper" && ++attempts%2===0) throw Error("helper unavailable");
        super(url,options);
      }
    };
  });
  await page.addScriptTag({url:"/engine/royal100.js"});
  const result=await page.evaluate(async()=>{
    const fallback=await Royal100({threads:4});
    const mode=fallback.mode;
    fallback.terminate();
    const e=await Royal100({mode:"threaded",threads:2});
    const lines=await new Promise(resolve=>{
      const lines=[];
      e.addMessageListener(line=>{
        if(!line.startsWith("info")) lines.push(line);
        if(line.startsWith("bestmove"))resolve(lines);
      });
      for(const cmd of ["setoption name Threads value 4","threads","go depth 2 searchmoves b1c3"])e.postMessage(cmd);
    });
    e.terminate();
    return [mode,...lines];
  });
  expect(result.slice(0,3)).toEqual(["single","error threads","threads: 2"]);
  expect(result[3]).toMatch(/^bestmove b1c3/);
});
