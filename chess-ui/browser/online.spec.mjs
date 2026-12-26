import {test,expect} from "@playwright/test";

test("two players reconnect while an anonymous viewer watches and replays",async({browser,baseURL})=>{
  const contexts=await Promise.all([1,2,3].map(()=>browser.newContext({baseURL,locale:"en-US"})));
  const pages=await Promise.all(contexts.map(c=>c.newPage()));
  const [white,black,viewer]=pages;
  const errors=[],engine=[];
  for(const p of pages){
    p.on("pageerror",e=>errors.push(e.message));
    p.on("request",r=>{if(r.url().includes("/engine/"))engine.push(r.url())});
  }
  try{
    await Promise.all([white,black].map(async p=>{
      await p.goto("/online");
      await p.getByRole("button",{name:"Play as a guest"}).click();
      await expect(p.getByRole("button",{name:"Create game"})).toBeEnabled();
    }));
    await viewer.goto("/");
    await expect(viewer.getByRole("heading",{name:"Active games"})).toBeVisible();
    await expect(viewer.locator('input[name="opponent"]')).toHaveCount(0);
    await white.locator('[name="color"]').selectOption("white");
    await white.getByRole("button",{name:"Create game"}).click();
    await expect(white).toHaveURL(/game\//);
    const url=white.url();
    const listing=viewer.locator(`a[href="${new URL(url).pathname}"]`);
    await expect(listing).toContainText("10+10");
    await listing.click();
    await expect(viewer.getByRole("heading",{name:"Open",exact:true})).toBeVisible();
    await viewer.goBack();
    await black.goto(url);
    await black.getByRole("button",{name:"Join",exact:true}).click();
    await expect(white.locator("cg-board piece")).toHaveCount(40);
    await expect(black.locator(".orientation-black")).toHaveCount(1);
    await expect(listing).toContainText("Watch");
    await listing.click();
    await expect(viewer.getByText("White to move")).toBeVisible();
    await expect(viewer.getByRole("button",{name:"Resign"})).toHaveCount(0);
    const text="<b>♟</b> "+"👑".repeat(491);
    const chat=white.getByRole("textbox",{name:"Message",exact:true});
    await chat.fill(text+"!");
    await expect(white.getByRole("button",{name:"Send"})).toBeDisabled();
    await chat.fill(text);
    await chat.press("Enter");
    await expect(black.getByRole("log")).toContainText(text);
    await expect(black.locator('[role="log"] b')).toHaveCount(0);
    await expect(viewer.getByRole("log")).toHaveCount(0);
    await black.getByRole("button",{name:"Mute opponent"}).click();
    await expect(black.getByRole("log")).toBeEmpty();
    const move=async (p,action)=>{
      const field=p.locator('[name="action"]');
      await field.fill(action);await field.press("Enter");
    };
    await move(white,"a2a3");
    await expect(black.locator('[name="action"]')).toBeVisible();
    await black.reload();
    await black.getByRole("button",{name:"Unmute opponent"}).click();
    await expect(black.getByRole("log")).toContainText(text);
    await black.getByRole("checkbox").check();
    await move(black,"a9a8");
    await white.getByRole("button",{name:"Accept",exact:true}).click();
    for(const p of pages)await expect(p.getByText("Draw · by agreement")).toBeVisible();
    await expect(white.getByRole("log")).toHaveCount(0);
    await viewer.reload();
    await viewer.getByRole("button",{name:"Previous move"}).click();
    await viewer.keyboard.press("ArrowLeft");
    await expect(viewer.getByRole("slider")).toHaveValue("1");
    await expect(viewer.getByText("Draw · by agreement")).toBeVisible();
    await viewer.getByRole("link",{name:"Royal Chess 100"}).click();
    await expect(viewer.getByRole("heading",{name:"Active games"})).toBeVisible();
    await expect(viewer.getByText("Connecting…")).toHaveCount(0);
    await expect(listing).toHaveCount(0);
    await viewer.getByRole("link",{name:"Enter lobby"}).click();
    await viewer.getByRole("button",{name:"Archive"}).click();
    await expect(viewer.locator(`a[href="${new URL(url).pathname}"]`)).toHaveCount(1);
    await viewer.getByRole("button",{name:"Leaderboard"}).click();
    await expect(viewer.getByText("No wins yet.")).toBeVisible();
    expect(await contexts[2].cookies()).toEqual([]);
    expect(errors).toEqual([]);
    expect(engine).toEqual([]);
  }finally{await Promise.all(contexts.map(c=>c.close()))}
});

test("offline setup and language switching stay accessible when the lobby is down",async({page})=>{
  await page.route("**/api/**",route=>route.abort());
  await page.setViewportSize({width:360,height:740});
  await page.goto("/");
  await expect(page.getByText(/Live games are unavailable/)).toBeVisible();
  await page.getByRole("button",{name:"Русский"}).click();
  await expect(page.getByRole("link",{name:"Войти в лобби"})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(360);
  await page.getByRole("link",{name:"Играть офлайн"}).click();
  await expect(page.locator('input[type="file"]')).toBeAttached();
  await page.reload();
  await expect(page.locator('input[type="file"]')).toBeAttached();
  await page.getByRole("link",{name:/Главная/}).click();
  await expect(page.getByRole("heading",{name:"Текущие партии"})).toBeVisible();
});
