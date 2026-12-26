import {test,expect} from "@playwright/test";
import {vectors} from "./rules.mjs";

test("native and threaded WASM agree on transitions and undo",async ({page})=>{
  await page.goto("/");
  if (!await page.evaluate(()=>typeof Royal100==="function"))
    await page.addScriptTag({url:"/engine/royal100.js"});
  await page.evaluate(async ()=>{
    window.engine = await Royal100();
    window.query = command => new Promise(resolve=>{
      function listener(line) {
        engine.removeMessageListener(listener);
        resolve(line);
      }
      engine.addMessageListener(listener);
      engine.postMessage(command);
    });
  });
  expect(await page.evaluate(()=>query("fen"))).toMatch(/^fen: rnbskqtbnr/);
  await vectors(async line=>JSON.parse((await page.evaluate(line=>query("rules "+line),line)).slice(7)));
});
