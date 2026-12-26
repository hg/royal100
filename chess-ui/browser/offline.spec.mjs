import { test, expect } from "@playwright/test";
import fixtures from "../test/data/coronation-rules.json" with {type:"json"};

test.beforeEach(async ({page}) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const {Game,defaultConfig} = await import("/src/game/game.ts");
    const {Engine,offlineWorker} = await import("/src/game/engine.ts");
    window.create = (choice=true,ms=5000) => new Game({
      createEngine: clocks => new Engine(clocks,offlineWorker,2,undefined,ms),
      choosePromotion: async () => "q",
      confirmPrincessPromotion: async () => choice,
    });
    window.config = {...defaultConfig,depth:2,opponent:"Human"};
  });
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
