import {test} from "node:test";
import assert from "node:assert/strict";
import {turn} from "./match.mjs";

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
