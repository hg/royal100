import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {resolve} from "node:path";
import {createRequire} from "node:module";
import {on, EventEmitter} from "node:events";

// Exactly one outstanding command on each engine. A late bestmove must be
// consumed before a subsequent game or command is allowed to start.
export async function connect(path, threads=1, rules=false) {
  let write, next, close;
  if (path.endsWith(".js")) {
    assert.ok(!rules,"Use UCI rules with WASM");
    const factory=createRequire(import.meta.url)(resolve(path));
    const mode=process.env.ROYAL100_WASM_MODE || "auto";
    const engine=await factory({threads,mode});
    const events=new EventEmitter();
    const lines=on(events,"line");
    engine.addMessageListener(text=>text.split(/\r?\n/).forEach(line=>events.emit("line",line)));
    write=text=>text.split("\n").forEach(line=>engine.postMessage(line));
    next=async()=> (await lines.next()).value[0];
    close=()=>engine.terminate();
    if (engine.mode && mode!=="auto") assert.equal(engine.mode,mode);
  } else {
    const child=spawn(resolve(path),rules?["--rules"]:[],{stdio:["pipe","pipe","inherit"]});
    const input=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    write=text=>child.stdin.write(text+"\n");
    next=async()=>{
      const {value,done}=await input.next();
      if(done) throw Error(`${path} exited unexpectedly`);
      return value;
    };
    close=()=>child.stdin.end();
  }
  let sequence=0;
  async function command(text,end,timeout=30000){
    const lines=[];
    let timer;
    try {
      const deadline=new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error(`${path}: timeout waiting for ${end}`)),timeout);
      });
      write(text);
      for (;;) {
        const line=await Promise.race([next(),deadline]);
        if (/^(error |No such option|Unknown command)/.test(line)) throw Error(`${path}: ${line}`);
        lines.push(line);
        if(end.test(line)) return lines;
      }
    } finally {clearTimeout(timer)}
  }
  async function request(body) {
    const id=String(++sequence);
    const cmd=(rules?"":"rules ")+JSON.stringify({id,...body});
    const result=(await command(cmd,rules?/^\{/:/^rules: /)).at(-1);
    const reply=JSON.parse(result.slice(rules?0:7));
    assert.equal(reply.id,id);
    delete reply.id;
    return reply;
  }
  async function install(fen,actions) {
    const {states,code}=await request({op:"replay",position:{fen},actions});
    assert.equal(states?.length,actions.length+1,`${code} ${fen}: ${actions.join(" ")}`);
    assert.ok((await request({op:"install",verified:String(sequence)})).installed);
    return states;
  }
  try {
    if(rules) assert.equal(JSON.parse(await next()).ready,true);
    else {
      const hello=await command("uci",/^uciok$/);
      const option=hello.find(s=>s.startsWith("option name Threads "));
      assert.ok(threads>=1 && threads<=Number(option?.match(/max (\d+)/)?.[1]));
      await command(`setoption name Threads value ${threads}\nucinewgame\nisready`,/^readyok$/);
    }
  } catch(error){close();throw error}
  return {command,request,install,close,write};
}

export function random(seed) {
  return ()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
}
export function normalized(s) {
  return {...s,legal:[...s.legal].sort(),checkers:[...s.checkers].sort()};
}
export function side960(rng) {
  const pick=items=>items[Math.floor(rng()*items.length)];
  for(;;) {
    const cells=Array(10).fill("");
    const files=Array.from(cells.keys());
    const place=(piece,test)=> {
      const file=pick(files.filter(f=>!cells[f]&&test(f)));
      if(file!==undefined) cells[file]=piece;
      return file;
    };
    const king=place("k",f=>f>0&&f<9);
    place("r",f=>f<king);
    place("r",f=>f>king);
    for(const [piece,parity] of [["b",0],["b",1],["s",1],["q",1]]) place(piece,f=>f%2===parity);
    for(const piece of "ntn")place(piece,()=>true);
    if(cells.every(Boolean))return cells.join("");
  }
}
