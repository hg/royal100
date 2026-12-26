import {test,expect} from "@playwright/test";

test("ticket confirmation and replacement keep one reserved membership",async({page})=>{
  // Drive the protocol directly without the home page's lobby subscription.
  await page.goto("/?play=offline");
  const data=await page.evaluate(async()=>{
    const {api,nonce}=await import("/src/online/protocol.ts");
    const conflict=await fetch("/api/session");
    const {attempt}=await api("session/prepare",undefined,{operation:"guest",generation:""});
    const me=await api("session/activate",undefined,{attempt});
    async function connect(view,handles=[]){
      const a=await api("ws-admissions",undefined,{view,handles});
      const socket=new WebSocket(`ws://${location.host}/ws`,["royal100","ticket."+a.ticket]);
      const received=[];
      let signal;
      socket.onmessage=e=>{received.push(JSON.parse(e.data));signal?.()};
      async function next(type){
        while(!received.some(m=>m.type===type))await new Promise(resolve=>signal=resolve);
        return received.splice(received.findIndex(m=>m.type===type),1)[0];
      }
      await new Promise(resolve=>socket.onopen=resolve);
      const send=m=>socket.send(JSON.stringify(m));
      send({type:"view",view});
      const snap=await next("snapshot");
      return {next,send,handle:a.proposed,snap,socket};
    }
    const a=await connect({generation:1,gameId:null});
    const command=data=>({type:"command",id:{window:a.snap.window,nonce:nonce()},...data});
    const ids=[];
    for(let i=0;i<2;i++){
      a.send(command({kind:"create",settings:{preset:"5+0",variant:"960",color:"random"}}));
      ids.push((await a.next("outcome")).outcome.gameId);
    }
    const closed=new Promise(resolve=>a.socket.onclose=e=>resolve(e.reason));
    const b=await connect({generation:2,gameId:ids[0]},[a.handle]);
    b.send({type:"view",view:{generation:3,gameId:ids[1]}});
    const snap=await b.next("snapshot");
    const reason=await closed;
    const presence=ids.map(id=>snap.lobby.games.find(g=>g.id===id).present);
    for(const gameId of ids){b.send(command({kind:"cancel",gameId}));await b.next("outcome")}
    return {reason,presence,conflict:conflict.status,alias:me.alias};
  });
  expect(data).toMatchObject({reason:"replaced",presence:[false,true],conflict:409});
});
