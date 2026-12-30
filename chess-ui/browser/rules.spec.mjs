import {test,expect} from "@playwright/test";
import {vectors} from "./rules.mjs";
import {searches} from "./search.mjs";

test("native and WASM agree on transitions, undo and search",async ({page})=>{
  test.setTimeout(300000);
  await page.goto("/?play=offline");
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
  await searches(command=>page.evaluate(cmd=>new Promise(resolve=>{
    const lines=[];
    function receive(line) {
      lines.push(...line.split("\n"));
      if (/^(rules:|best|error|readyok)/.test(lines.at(-1))) {
        engine.removeMessageListener(receive);
        resolve(lines);
      }
    }
    engine.addMessageListener(receive);
    for (const line of cmd.split("\n")) engine.postMessage(line);
  }),command));
});
