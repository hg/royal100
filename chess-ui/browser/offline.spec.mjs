import { test, expect } from "@playwright/test";
import fixtures from "../test/data/coronation-rules.json" with {type:"json"};
import {readFileSync} from "node:fs";

test.beforeEach(async ({page}) => {
  await page.goto("/?play=offline");
  await page.evaluate(async () => {
    const {Game,defaultConfig} = await import("/src/game/game.ts");
    const {Engine,offlineWorker} = await import("/src/game/engine.ts");
    window.create = (choice=true,ms=5000) => new Game({
      createEngine: clocks => new Engine(clocks,offlineWorker,2,undefined,ms),
      choosePromotion: async () => "q",
      confirmPrincessPromotion: async () => choice,
    });
    window.config = {...defaultConfig,depth:2,plyTime:undefined,opponent:"Human"};
  });
});

test("Grandmaster uses measured WASM search speed to set the move time", async ({page}) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "hardwareConcurrency", {value: 2});
    window.calibrationSamples = [];
    Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener("message", ({data}) => {
          const stats = /^info string completed \d+ nodes (\d+) ms (\d+)$/.exec(data);
          if (stats) window.calibrationSamples.push([Number(stats[1]), Number(stats[2])]);
        });
      }
    };
  });

  const grandmaster = page.getByRole("button", {name: "Grandmaster", exact: true});
  await grandmaster.click();
  await expect(grandmaster).toHaveAttribute("aria-pressed", "true");

  const {samples, sliderValue, seconds} = await page.evaluate(async () => {
    const {moveTimeToSlider, sliderToMoveTime} = await import("/src/game/types.ts");
    const samples = window.calibrationSamples;
    const nodes = samples.reduce((sum, [count]) => sum + count, 0);
    const ms = samples.reduce((sum, [, time]) => sum + time, 0);
    const sliderValue = moveTimeToSlider(6000 * ms / nodes);
    return {samples, sliderValue, seconds: sliderToMoveTime(sliderValue)};
  });
  expect(samples).toHaveLength(2);
  for (const [nodes, milliseconds] of samples) {
    expect(nodes).toBeGreaterThan(0);
    expect(milliseconds).toBeGreaterThan(0);
  }
  const slider = page.getByRole("slider", {name: "Computer level"});
  await expect(slider).toHaveValue(String(sliderValue));
  await expect(slider).toHaveAttribute("aria-valuetext", `${seconds} sec`);
  await expect(page.getByRole("group", {name: "Difficulty presets"}).getByRole("status")).toBeEmpty();
  await expect(page.getByRole("button", {name: "Start game", exact: true})).toBeEnabled();
  await page.getByText("Advanced settings", {exact: true}).click();
  await expect(page.getByRole("spinbutton")).toHaveCount(0);
  await slider.press("Home");
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "0.1 sec");
  await expect(grandmaster).toHaveAttribute("aria-pressed", "false");
});

test("manual adjustment cancels calibration and a failed retry keeps the chosen time", async ({page}) => {
  let fail = false;
  await page.route("**/engine/offline.js", route => route.fulfill({
    contentType: "application/javascript",
    headers: {"Cross-Origin-Embedder-Policy": "require-corp"},
    body: `self.onmessage = ({data}) => {
      if (data === "isready") postMessage("readyok");
      if (${fail} && data.startsWith("go ")) postMessage("error worker");
    };`,
  }));
  const master = page.getByRole("button", {name: "Master", exact: true});
  const start = page.getByRole("button", {name: "Start game", exact: true});
  const slider = page.getByRole("slider", {name: "Computer level"});

  const search = page.waitForEvent("console", {predicate: event => event.text() === "request: go movetime 350"});
  await master.click();
  await search;
  await expect(page.getByText("Calibrating Master on this device…")).toBeVisible();
  await expect(start).toBeDisabled();
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "1.25 sec");
  await expect(start).toBeEnabled();

  fail = true;
  await master.click();
  await expect(page.getByText("Could not calibrate the engine. Try again or set the time manually.")).toBeVisible();
  await expect(slider).toHaveAttribute("aria-valuetext", "1.25 sec");
  await expect(start).toBeEnabled();
});

for (const [label, seconds, timed] of [["Untimed game", 2, false], ["Timed game", 0.15, true]]) {
  test(`${label} starts an uncapped threaded search`, async ({page}) => {
    await page.evaluate(() => Object.defineProperty(navigator, "hardwareConcurrency", {value: 4}));
    const slider = page.getByRole("slider", {name: "Computer level"});
    await expect(page.getByText("1 sec", {exact: true})).toBeVisible();
    const position = await page.evaluate(async (value) => {
      const {moveTimeToSlider} = await import("/src/game/types.ts");
      return moveTimeToSlider(value);
    }, seconds);
    await slider.fill(String(position));
    await expect(slider).toHaveAttribute("aria-valuetext", `${seconds} sec`);
    if (!timed) await page.getByRole("button", {name: "Unlimited", exact: true}).click();
    await page.getByRole("radio", {name: "Black", exact: true}).locator("..").click();
    const threads = page.waitForEvent("console", {
      predicate: event => event.text() === "request: setoption name Threads value 4",
    });
    const search = page.waitForEvent("console", {
      predicate: event => event.text().startsWith("request: go "),
    });
    await page.getByRole("button", {name: "Start game", exact: true}).click();
    const [, request] = await Promise.all([threads, search]);
    const command = request.text();
    const args = /^request: go movetime (\d+)( wtime \d+ btime \d+ winc \d+ binc \d+)?$/.exec(command);
    expect(args, command).not.toBeNull();
    expect(Number(args[1])).toBeGreaterThan(seconds * 500);
    expect(Number(args[1])).toBeLessThanOrEqual(seconds * 1100);
    expect(Boolean(args[2])).toBe(timed);
    await expect.poll(() => page.evaluate(async () => {
      const {listSavedGames} = await import("/src/game/savedGames.ts");
      const [game] = await listSavedGames();
      return game?.moveCount;
    })).toBe(1);
    if (!timed) {
      await expect(page.getByRole("meter", {name: "Evaluation"})).toHaveAttribute(
        "aria-valuetext", /^(Even position|(White|Black) ahead · \d+%)$/,
      );
    }
    const moveTime = await page.evaluate(async () => {
      const {listSavedGames} = await import("/src/game/savedGames.ts");
      const [game] = await listSavedGames();
      return game?.config.plyTime;
    });
    expect(moveTime).toBe(seconds);
  });
}

test("unlimited clocks and search can be selected independently and used in a game", async ({page}) => {
  const clock = page.getByRole("group", {name: "Time per side"});
  const unlimitedClock = clock.getByRole("button", {name: "Unlimited", exact: true});
  const increment = page.getByRole("group", {name: "Increment per move"});
  await expect(increment.getByRole("button", {name: "10 sec", exact: true})).toHaveAttribute("aria-pressed", "true");
  await unlimitedClock.click();
  await expect(increment).toBeHidden();
  await clock.getByRole("button", {name: "5 min", exact: true}).click();
  await expect(increment.getByRole("button", {name: "10 sec", exact: true})).toHaveAttribute("aria-pressed", "true");

  const slider = page.getByRole("slider", {name: "Computer level"});
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext", "Unlimited");
  await slider.press("ArrowLeft");
  await expect(slider).toHaveAttribute("aria-valuetext", "60 sec");
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "Unlimited");
  await expect(increment).toBeVisible();
  await unlimitedClock.click();
  await page.getByRole("radio", {name: "Black", exact: true}).locator("..").click();

  const search = page.waitForEvent("console", {predicate: event => event.text() === "request: go infinite"});
  await page.getByRole("button", {name: "Start game", exact: true}).click();
  await search;
  await page.getByRole("button", {name: "Stop search"}).click();
  await page.getByRole("button", {name: /^Resign\b/}).click();
  await page.getByRole("dialog").getByRole("button", {name: "Resign", exact: true}).click();
  const result = page.getByRole("dialog", {name: "Game over"});
  await expect(result.getByText("White wins: resignation")).toBeVisible();
  const winner = result.locator(".piece-preview.k-piece.white");
  await expect(winner).toBeVisible();
  await expect(winner).toHaveCSS("background-image", /wK[.-]/);
  await result.getByRole("button", {name: "Close", exact: true}).click();
  await page.getByRole("button", {name: /^Exit\b/}).click();
  await expect(unlimitedClock).toHaveAttribute("aria-pressed", "true");
  await expect(slider).toHaveAttribute("aria-valuetext", "Unlimited");
  const pastGames = page.getByRole("region", {name: "Past games"});
  await expect(pastGames.getByText(/ · White$/)).toBeVisible();
});

for(const [name,base] of [["reconverging-history",3],["suppressed-coronation",2],["stale-coronation-right",2],["coronation-timeout",54]]) {
  test(`migrate and reload ${name}`,async ({page})=>{
    const file=readFileSync(`test/data/${name}.royal100`,"utf8");
    const result=await page.evaluate(async text=>{
      const {parseState,recoverCoronationTimeout}=await import("/src/game/state.ts");
      const original=parseState(text);
      const game=create();
      const saved=recoverCoronationTimeout(original)??original;
      if (saved.config.depth>3) saved.config.depth=2;
      await game.restoreGame(saved);
      const checkpoint=game.serialize();
      game.dispose();
      const next=create();
      await next.restoreGame(checkpoint);
      const copy=next.serialize();
      if (copy.moves.length===4) await next.undoMove(2);
      const undo=next.serialize();
      next.dispose();
      return {checkpoint,copy,undo};
    },file);
    expect(result.copy.moves).toEqual(result.checkpoint.moves);
    expect(result.copy.version).toBe(2);
    if (name!=="coronation-timeout") expect(result.copy.replayCheckpoint.basePly).toBe(base);
    else expect(result.copy.moves[54].decision).toMatch(/accepted|declined/);
    if (name==="suppressed-coronation") expect(result.copy.moves[0].decision).toBeUndefined();
    if (name==="reconverging-history") expect(result.undo.replayCheckpoint).toMatchObject({basePly:1,actions:["b10c8"]});
  });
}

test("a checkpoint during the choice preserves the capture and its clock",async ({page})=>{
  const result=await page.evaluate(async fen=>{
    const {Game}=await import("/src/game/game.ts");
    const {Engine,offlineWorker}=await import("/src/game/engine.ts");
    let checkpoint;
    const game=new Game({createEngine:c=>new Engine(c,offlineWorker),confirmPrincessPromotion:async()=>{
      checkpoint=game.serialize();
      return true;
    }});
    await game.newGame({...config,fen});
    await game.move("j2","j8");
    game.dispose();
    const next=create(false);
    await next.restoreGame(checkpoint);
    const after=next.serialize();
    next.dispose();
    return {checkpoint,after};
  },fixtures[4].startFen);
  expect(result.checkpoint.runningSide).toBe("black");
  expect(result.checkpoint.moves[0].decision).toBe("pending");
  expect(result.after.moves[0].decision).toBe("declined");
  expect(result.after.state.reason).toBe("Mate");
  expect(result.after.runningSide).toBeNull();
  expect(result.after.clocks.white.remaining).toBe(result.checkpoint.clocks.white.remaining);
});

test("leaving a pending crown waits for the strict IndexedDB transaction",async({page})=>{
  await page.locator('input[name="opponent"]').nth(1).locator("..").click();
  await page.locator("details summary").first().click();
  await page.locator("#fen").fill(fixtures[4].startFen);
  await page.getByRole("button",{name:"Start game",exact:true}).click();
  await expect(page.locator("cg-board piece")).toHaveCount(6);
  await page.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(snapshot,...args){
      const result=put.call(this,snapshot,...args);
      if(this.name==="snapshots"&&snapshot.moves[0]?.decision==="pending"&&!window.held){
        window.held=true;
        // Keep the real read/write transaction alive, including the summary.
        const hold=()=>{if(!window.release)this.get(args[0]).onsuccess=hold};
        hold();
      }
      return result;
    };
  });
  const board=page.locator("cg-board");
  const box=await board.boundingBox();
  for(const y of [8.5,2.5])await board.click({position:{x:box.width*.95,y:box.height*y/10}});
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.waitForFunction(()=>window.held);
  await page.evaluate(()=>dispatchEvent(new Event("offline-exit")));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(board).toBeVisible();
  await page.evaluate(()=>{window.release=true});
  await expect(page.locator("#fen")).toBeAttached();
  await page.reload();
  const saved=await page.evaluate(async()=>{
    const {listSavedGames,readSavedGame}=await import("/src/game/savedGames.ts");
    const [summary]=await listSavedGames();
    return {summary,snapshot:await readSavedGame(summary.id)};
  });
  expect(saved.summary.moveCount).toBe(1);
  expect(saved.snapshot.moves[0].decision).toBe("pending");
  expect(saved.summary.clocks).toEqual(saved.snapshot.clocks);
  await page.getByRole("button",{name:"Continue"}).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("the game publishes capture, decision, terminal result and forced reply",async ({page})=>{
  for (const [index,accept,opponent] of [[4,false,"Human"],[4,true,"Computer"],[5,true,"Human"]]) {
    const result = await page.evaluate(async ({fen,accept,opponent})=>{
      const game = create(accept);
      const events = [];
      game.subscribe(()=>events.push(game.moves[0]?.decision));
      await game.newGame({...config,fen,opponent});
      await game.move("j2","j8");
      const data = {events,state:game.state,moves:game.moves};
      game.dispose();
      return data;
    },{fen:fixtures[index].startFen,accept,opponent});
    expect(result.events).toContain("pending");
    expect(result.moves[0].decision).toBe(accept?"accepted":"declined");
    if (opponent==="Computer") expect(result.moves[1].to).toBe("j9");
    else expect(result.state.reason).toBe("Mate");
  }
});

test("capturing the last non-king piece ends the game as a draw", async ({page}) => {
  const final = await page.evaluate(async () => {
    const game = create();
    await game.newGame({...config, fen:"9k/55/55/55/55/55/55/55/1n8/K9 w - - - 0 1"});
    await game.move("a1","b2");
    return game.serialize();
  });
  expect(final.state).toEqual({state:"Draw",reason:"InsufficientMaterial"});
  expect(final.runningSide).toBeNull();
  expect(final.moves).toHaveLength(1);
  expect(final.moves[0]).toMatchObject({action:"a1b2",captured:{role:"n-piece"}});
});

test("an old active save with only kings finishes without losing its history", async ({page}) => {
  const restored = await page.evaluate(async () => {
    const start = "9k/55/55/55/55/55/55/55/1K8/55 b - - - 0 1";
    const end = "8k1/55/55/55/55/55/55/55/1K8/55 w - - - 1 2";
    const game = create();
    await game.restoreGame({
      version:2, config:{...config,fen:start}, state:{state:"Playing"}, undo:config.undo,
      runningSide:"white", clocks:{white:{remaining:600000,total:600000},black:{remaining:610000,total:610000}},
      replayCheckpoint:{basePly:0,position:{fen:start},actions:["j10i10"]},
      moves:[{action:"j10i10",from:"j:",to:"i:",color:"black",piece:{role:"k-piece",color:"black"},
        fen:end,check:false,mate:false}],
    });
    return game.serialize();
  });
  expect(restored.state).toEqual({state:"Draw",reason:"InsufficientMaterial"});
  expect(restored.runningSide).toBeNull();
  expect(restored.moves.map(move => move.action)).toEqual(["j10i10"]);
});

test("synchronous worker stall leaves UI responsive, releases validation and allows recovery",async ({page})=>{
  let stalled = true;
  await page.route("**/engine/offline.js",async route=>{
    const response = await route.fetch();
    const inject = `const dispatch = self.onmessage;
      self.onmessage = e => e.data.includes('"a2a3"') ? (()=>{while(true){}})() : dispatch(e);`;
    await route.fulfill({response,body:await response.text() + (stalled?"\n"+inject:"")});
  });
  await page.evaluate(async ()=>{
    window.game=create(true,800);
    await game.newGame(config);
    window.moving=game.move("a2","a3");
  });
  expect(await page.evaluate(()=>game.phase)).toBe("validating");
  expect(await page.evaluate(()=>moving)).toBe(false);
  expect(await page.evaluate(()=>game.phase)).toBe("engineUnavailable");
  stalled=false;
  await page.evaluate(()=>game.retryEngine());
  expect(await page.evaluate(()=>game.phase)).toBe("ready");
  expect(await page.evaluate(()=>game.moves.length)).toBe(0);
});
