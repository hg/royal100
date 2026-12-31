// Run from chess-ui after deploy/package.sh. All processes,
// state and proxy configuration are private to this test.
import {test,expect,chromium} from "@playwright/test";
import {execFileSync,spawn,spawnSync} from "node:child_process";
import {createHash,randomBytes,X509Certificate} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {once} from "node:events";
import {getCACertificates,setDefaultCACertificates} from "node:tls";
// Opening, pending capture, pre-capture and promotion snapshots saved by
// the pre-migration worker. Never seed a recovery test from the new worker.
import replies from "../test/data/worker-afb9728.json" with {type:"json"};

const origin="https://127.0.0.1:14200";
const listener="127.0.0.1:14201";
const ready=`http://${listener}/ready`;
const server=resolve("../dist/bin/royal100"),worker=resolve("../dist/bin/rules");
const headers={"X-Royal100-Version":"1"};
const token=(n=16)=>randomBytes(n).toString("base64url");
const digest=s=>createHash("sha256").update(s).digest("hex");
const git=(...args)=>execFileSync("git",args,{encoding:"utf8"}).trim();
const read=path=>readFileSync(path,"utf8");
const id=Object.fromEntries(["open","waiting","playing","choice","review","finished","void","promotion"].map(k=>[k,token()]));
const cookies={white:token(32),black:token(32),revoked:token(32)};
const input={id:{window:token(),nonce:token()},kind:"move",gameId:id.review,from:"a2",to:"a3",boardRevision:1};

function seed(file){
  // The hosted predecessor is offline only. Use the first online schema
  // from the previous milestone and positions from the frozen fixture set.
  const db=new DatabaseSync(file);
  db.exec(git("show","ce18db2:server/internal/store/schema.sql"));
  const now=Date.now()*1000;
  for(const [name,cookie] of Object.entries(cookies)){
    db.prepare("INSERT INTO accounts VALUES(?,?,NULL,0,'')").run(name,name==="black"?"SilverFox32":name.toUpperCase());
    db.prepare("INSERT INTO sessions VALUES(?,?,?,?,?)").run(digest(cookie),name,token(),now+86400e6,Number(name==="revoked"));
  }
  for(const [kind,ID] of Object.entries(id)){
    const Status=["choice","promotion"].includes(kind)?"playing":kind;
    const lobby=["waiting","open"].includes(kind),ended=["finished","void"].includes(kind);
    const Board=kind==="choice"?replies[1]:kind==="promotion"?replies[3]:replies[0];
    const game={ID,Status,Creator:"white",Guest:kind==="open"?"":"black",Settings:{preset:"10+10",variant:"standard",color:"white"},
      Revision:1,Deadline:now+(kind==="open"?300:kind==="waiting"?60:600)*1e6};
    if(!lobby)Object.assign(game,{Board,White:"white",Black:"black",Remaining:[600e6,600e6],StartedAt:now,BoardRevision:1,Frame:0});
    if(kind==="review")Object.assign(game,{ReviewUntil:now+900e6,Through:1});
    if(kind==="choice")Object.assign(game,{Frame:1,Revision:2,BoardRevision:2});
    if(ended)Object.assign(game,{Frame:1,Revision:2,Deadline:0,Result:kind==="finished"?
      {state:"Win",side:"white",reason:"Resign"}:{state:"Void",reason:"Validation failed"}});
    db.prepare("INSERT INTO games VALUES(?,?,?,?,0)").run(ID,Status,game.ReviewUntil??game.Deadline,JSON.stringify(game));
    db.prepare("INSERT INTO seats VALUES(?,1,'white',?)").run(ID,lobby?null:"white");
    if(game.Guest)db.prepare("INSERT INTO seats VALUES(?,2,'black',?)").run(ID,lobby?null:"black");
    if(!lobby){
      db.prepare("INSERT INTO frames VALUES(?,0,1,?)").run(ID,JSON.stringify({...game,Status:"playing",
        Board:kind==="choice"?replies[2]:Board,Frame:0,Revision:1,BoardRevision:1,Result:null}));
      if(game.Frame)db.prepare("INSERT INTO frames VALUES(?,1,1,?)").run(ID,JSON.stringify(game));
    }
  }
  db.prepare("INSERT INTO results VALUES(?,?,'Resign','white')").run(id.finished,now);
  db.prepare(`INSERT INTO receipts(account,window,nonce,session,game,seq,received,input,observed,attempts)
    VALUES('white',?,?,'revoked',?,1,?,?,1,3)`).run(input.id.window,input.id.nonce,id.review,now-1,JSON.stringify(input));
  db.close();
}

test("packaged upgrade, clock gate, recovery, Caddy, reconnect and offline fallback",async({launchOptions})=>{
  test.skip(!process.env.REHEARSE);
  test.setTimeout(90000);
  const dir=mkdtempSync(join(tmpdir(),"royal100-release-"));
  const state=join(dir,"game.db"),bad=join(dir,"bad.db");
  const args=["-listen",listener,"-origin",origin,"-worker",worker,"-database",state];
  const env={...process.env,PATH:`${dir}:${process.env.PATH}`,XDG_DATA_HOME:dir,XDG_CONFIG_HOME:dir};
  const children=new Set();
  let browser;
  function launch(cmd,args){
    const child=spawn(cmd,args,{cwd:dir,env,stdio:"inherit"});
    children.add(child);
    child.once("exit",()=>children.delete(child));
    return child;
  }
  async function stop(child){
    if(!children.has(child))return;
    const done=once(child,"exit");
    child.kill();
    await done;
  }
  async function wait(url){
    await expect.poll(async()=>fetch(url).then(r=>r.status,()=>0),{timeout:10000}).toBe(200);
  }
  async function start(){
    const child=launch(server,args);
    await wait(ready);
    const info=await (await fetch(ready)).json();
    expect(info).toMatchObject({schema:1,buildId:git("rev-parse","HEAD"),reviews:0});
    console.log(info);
    return child;
  }
  function refuse(extra,reason){
    const result=spawnSync(server,[...args,...extra],{cwd:dir,env,encoding:"utf8",timeout:5000});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(reason);
  }
  const api=async path=>(await fetch(`${origin}/api/${path}`,{headers})).json();
  const game=async key=>(await api(`games/${id[key]}`)).game;
  try{
    writeFileSync(join(dir,"chronyc"),'#!/bin/sh\ntest "$1" = waitsync && test -f synced\n',{mode:0o755});
    refuse([],"clock synchronization failed");
    writeFileSync(join(dir,"synced"),"");
    seed(state);
    copyFileSync(state,join(dir,"backup.db"));
    refuse(["-worker",resolve("../engine/royal100")],"incompatible rules worker");
    const broken=new DatabaseSync(bad);
    broken.exec("PRAGMA user_version=999");
    refuse(["-database",bad],"unsupported schema");
    broken.exec("PRAGMA user_version=0; CREATE TABLE games(id)");
    refuse(["-database",bad],"already exists");
    expect(broken.prepare("SELECT name FROM sqlite_master WHERE name='accounts'").get()).toBeUndefined();
    broken.close();
    expect(readFileSync(state).equals(readFileSync(join(dir,"backup.db")))).toBe(true);

    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost",
      "-addext","subjectAltName=IP:127.0.0.1","-keyout","server.key","-out","server.pem"],{cwd:dir,stdio:"ignore"});
    const certificate = read(join(dir,"server.pem"));
    setDefaultCACertificates([...getCACertificates(), certificate]);
    // Chromium's service worker fetches require trust at the browser level.
    const key = new X509Certificate(certificate).publicKey.export({type: "spki", format: "der"});
    const pin = createHash("sha256").update(key).digest("base64");
    browser = await chromium.launch({
      ...launchOptions,
      args: [...(launchOptions.args ?? []), `--ignore-certificate-errors-spki-list=${pin}`],
    });
    const site=read("../deploy/chess.conf").replace("www.royalchess100.com, royalchess100.com",origin)
      .replace("import common","bind 127.0.0.1\n\ttls server.pem server.key\n\timport common")
      .replace("/var/www/chess",resolve("../dist/web")).replace("127.0.0.1:8081",listener);
    writeFileSync(join(dir,"Caddyfile"),"{\n\tadmin off\n\tauto_https off\n}\n"+
      "(common) {\n\tencode zstd gzip\n\theader {\n\t\tStrict-Transport-Security \"max-age=63072000; includeSubDomains; preload\"\n\t\tX-Content-Type-Options nosniff\n\t\tX-Frame-Options DENY\n\t\tCross-Origin-Embedder-Policy require-corp\n\t\tCross-Origin-Opener-Policy same-origin\n\t}\n}\n\n"+site);
    launch("caddy",["run","--config","Caddyfile"]);
    await wait(origin);
    let proc=await start();
    for(const path of ["/","/online","/game/"+id.choice]){
      const r=await fetch(origin+path,{method:"HEAD"});
      expect(r.status).toBe(200);
      expect(r.headers.get("Cache-Control")).toBe("no-cache");
      expect(r.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
      expect(r.headers.get("Cross-Origin-Embedder-Policy")).toBe("require-corp");
    }
    for(const path of ["/ready","/assets/missing.js","/game/x/y","/game/broken.png","/game.db"])
      expect((await fetch(origin+path)).status).toBe(404);
    expect((await fetch(origin+"/online",{method:"POST"})).ok).toBe(false);
    expect((await fetch(origin+"/api/session")).status).toBe(409);
    expect(await (await fetch(origin+"/api/session",{headers:{...headers,Cookie:`__Host-royal100-old=${cookies.revoked}`}})).json()).toMatchObject({alias:""});
    for(const key of ["open","waiting","playing","finished","void"])expect((await game(key)).status).toBe(key);
    expect((await api("archive?alias=silverfox32")).games).toMatchObject([{id:id.finished,black:"SilverFox32"}]);
    expect(await game("review")).toMatchObject({status:"playing",boardRevision:2,turn:"black",remaining:[610000,600000]});
    const replay=await api("games/"+id.finished);
    const black=await browser.newPage({locale:"en-US"});
    await black.context().addCookies([{name:"__Host-royal100-black",value:cookies.black,url:origin,secure:true,httpOnly:true}]);
    await black.goto(`${origin}/game/${id.choice}`);
    await expect(black.getByRole("button",{name:"Decline"})).toBeVisible();
    const msg=black.getByRole("textbox",{name:"Message"});
    await msg.fill("still private");
    await msg.press("Enter");
    await expect(black.getByRole("log")).toContainText("still private");
    await stop(proc);
    proc=await start();
    await expect(black.getByRole("log")).toContainText("still private",{timeout:10000});
    await black.getByRole("button",{name:"Decline"}).click();
    await expect(black.getByText("White wins · checkmate")).toBeVisible();
    expect(await api("leaderboard")).toEqual([{alias:"WHITE",rank:1,wins:2}]);
    const white=await browser.newPage({locale:"en-US"});
    await white.context().addCookies([{name:"__Host-royal100-white",value:cookies.white,url:origin,secure:true,httpOnly:true}]);
    await white.goto(`${origin}/game/${id.promotion}`);
    await white.locator('[name="action"]').fill("a9b10");
    await white.locator('[name="action"]').press("Enter");
    await white.getByRole("button",{name:"Knight"}).click();
    await expect.poll(async()=>(await game("promotion")).pending).toBe(true);
    await white.close();
    const old=await browser.newPage({locale:"en-US"});
    await old.route("**/api/**",r=>r.continue({headers:{...r.request().headers(),"x-royal100-version":"0"}}));
    await old.goto(origin+"/online");
    await expect(old.getByRole("button",{name:"Reload"})).toBeVisible();
    await old.close();
    await stop(proc);
    proc=await start();
    expect(await game("review")).toMatchObject({boardRevision:2,turn:"black"});
    expect(await game("promotion")).toMatchObject({pending:true});
    expect((await api("games/"+id.finished)).frames).toEqual(replay.frames);
    await black.reload();
    await expect(black.getByText("White wins · checkmate")).toBeVisible();
    await expect(black.getByRole("log")).toHaveCount(0);
    await stop(proc);
    const db=new DatabaseSync(state,{readOnly:true});
    expect(db.prepare("SELECT COUNT(*) n FROM chat").get().n).toBe(0);
    expect(db.prepare("SELECT COUNT(*) n FROM receipts WHERE outcome IS NULL").get().n).toBe(0);
    db.close();
    await black.close();

    const local = await browser.newContext({locale: "en-US"});
    await local.addInitScript(() => Object.defineProperty(navigator, "hardwareConcurrency", {value: 2}));
    const firstVisit = await local.newPage();
    await firstVisit.goto(origin);
    const version = git("show","-s","--format=%cs · %h","--abbrev=10","HEAD");
    await expect(firstVisit.getByRole("link", {
      name: new RegExp(`^Source code · ${version}$`),
    })).toBeVisible();
    await expect(firstVisit.getByText(/Live games are unavailable/)).toBeVisible();
    const readyNotice = "Now you can play fully offline";
    await expect(firstVisit.getByText(readyNotice)).toBeVisible();
    await firstVisit.close();

    await local.setOffline(true);
    const offline = await local.newPage();
    const home = await offline.goto(origin);
    expect(home.fromServiceWorker()).toBe(true);
    expect(await offline.evaluate(() => crossOriginIsolated)).toBe(true);
    await expect(offline.getByText(readyNotice)).toHaveCount(0);
    await offline.getByRole("link", {name: "Play offline"}).click();
    await offline.reload();
    await offline.getByRole("combobox", {name: "Maximum time per move"}).selectOption("0.1");
    await offline.getByRole("radio", {name: "Black", exact: true}).locator("..").click();
    await offline.getByRole("button", {name: "Start game", exact: true}).click();
    await expect(offline.getByTitle("Total half-moves")).toHaveText("1");

    await offline.reload();
    await offline.locator('input[type="file"]').setInputFiles("test/data/reconverging-history.royal100");
    const imported = offline.getByRole("listitem").filter({hasText: "reconverging-history.royal100"});
    await imported.getByRole("button", {name: "Continue"}).click();
    await expect(offline.locator("cg-board piece")).toHaveCount(4);
    await local.close();
  }finally{
    await Promise.all([browser?.close(), ...[...children].map(stop)]);
    rmSync(dir,{force:true,recursive:true});
  }
});
