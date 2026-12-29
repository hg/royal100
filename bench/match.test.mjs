import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {turn,journal,summary} from "./match.mjs";
import {verifyGame} from "./replay-match.mjs";

test("confidence intervals resample both colours together",()=>{
  const result=summary([[1,0],[0,1],[.5,.5]],100960);
  assert.deepEqual(result,{wins:2,draws:2,losses:2,score:.5,ci95:[.5,.5]});
});

test("journal verification counts a split turn once, including time losses",async()=>{
  const result={state:"Win",side:"black",reason:"Mate"};
  const game={fen:"start",opening:[],white:0,actions:["accept","a1a2"],times:[[1,275]],result,score:1};
  const request=async({action})=>({state:{
    turn:action==="a1a2"?"white":"black",
    legal:action?["a1a2"]:["accept"],record:{action},result:action==="a1a2"?result:null,
  }});
  assert.equal(await verifyGame(request,game,275),1);
  const late={...game,actions:["accept"],times:[[1,275.1]],result:"time",score:0};
  assert.equal(await verifyGame(request,late,275),0);
  await assert.rejects(verifyGame(request,{...late,times:[[1,275]]},275));
  await assert.rejects(verifyGame(request,{...game,score:0},275));
});

test("a match resumes between colours and rejects changed binaries or openings",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"royal-match-"));
  t.after(()=>rmSync(dir,{recursive:true}));
  const path=join(dir,"games.jsonl");
  const config={sha256:["a","b"]};
  const saved={fen:"start",opening:["a2a3"],white:0,score:1};
  await journal(path,config)(saved.fen,saved.opening,0,async()=>saved);
  assert.throws(()=>journal(path,{sha256:["a","c"]}));
  await assert.rejects(journal(path,config)("other",[],0,assert.fail));
  const resume=journal(path,config);
  assert.deepEqual(await resume(saved.fen,saved.opening,0,assert.fail),saved);
  const other={...saved,white:1};
  assert.deepEqual(await resume(saved.fen,saved.opening,1,async()=>other),other);
});

test("the clock includes one grace period across both coronation searches",async()=>{
  for(const [first,second,ms,timeout] of [[134.25,140.75,115,false],[134.25,140.76,115,true],[249.1,0,null,false],[275,0,null,false],[275.01,0,null,true]]){
    let time=0;
    const requests=[],actions=[];
    const result=await turn({pending:{},legal:["accept","decline"]},async budget=>{
      requests.push(budget);
      time+=requests.length===1?first:second;
      return [requests.length===1?"accept":"b1c3"];
    },async action=>{
      time+=1000;
      actions.push(action);
      return {legal:["b1c3"]};
    },()=>time);
    assert.equal(result.timeout,timeout);
    assert.deepEqual(requests,ms?[250,ms]:[250]);
    if(!timeout)assert.deepEqual(actions,["accept","b1c3"]);
  }
});

test("a supplied reply requires a live position and no extra search",async()=>{
  for(const result of [null,{state:"Win"}]){
    const actions=[];
    await turn({pending:{},legal:["accept"]},async()=>["accept","a1a2"],async a=>{
      actions.push(a);
      return {result,legal:result?[]:["a1a2"]};
    },()=>0);
    assert.deepEqual(actions,result?["accept"]:["accept","a1a2"]);
  }
});
