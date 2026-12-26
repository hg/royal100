import type { RulesState } from "../game/engineTypes.ts";

export interface Session {alias:string;generation:string;registered:boolean}
export interface View {gameId:string|null;generation:number}
export type Settings = {variant:"standard"|"960";color:"white"|"black"|"random";preset:string;opponent?:string};
export interface Listing {
  id:string;status:"open"|"waiting"|"playing"|"review"|"finished"|"void"|"canceled";
  creator:string;guest:string;white:string;black:string;settings:Settings;present:boolean;
  turn:"white"|"black";pending:boolean;revision:number;boardRevision:number;frame:number;
  remaining:[number,number];serverTime:number;deadline:number;
  result:{side?:"white"|"black";reason:string;state:string}|null;
}
export interface Game extends Listing {
  board?:RulesState;
  offer?:{id:string;side:"white"|"black"};
  opponentPresent?:boolean;
}
export interface Lobby {games:Listing[];mine:Listing[];create:Outcome;join:Outcome}
export interface Command {
  kind:string;gameId?:string;settings?:Settings;boardRevision?:number;
  from?:string;to?:string;promotion?:string;offerDraw?:boolean;choice?:string;offerId?:string;
}
export interface ID {nonce:string;window:string}
export interface Outcome {id:ID;code:string;gameId?:string;retryAfterMs?:number;maximum?:number;limit?:string;scope?:string}
export interface Admission {ticket:string;matched?:string;proposed?:string}
export interface Lookup {game:Game;frames:Game[]}
export interface ChatLine {seq:number;sender:string;text:string;sent:number}
export interface Leader {rank:number;alias:string;wins:number}
export type Wire =
  | {type:"chatPage"|"chatMessage";view:View;messages:ChatLine[];older?:boolean}
  | {type:"chatError";code:string;view:View;operation:string}
  | {type:"snapshot";view:View;socket:string;window:string;session:string;lobby:Lobby;game?:Game}
  | {type:"game";view:View;game:Game}
  | {type:"lobby";lobby:Lobby}
  | {type:"window";window:string}
  | {type:"received"|"outcome";outcome:Outcome}
  | {type:"error";code:string};

export function nonce(){
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll("+","-").replaceAll("/","_").slice(0,22);
}

export class Failure extends Error {
  retry = 0;
  takeover = false;
}
export async function api<T>(path:string, signal?:AbortSignal, body?:unknown):Promise<T>{
  const res=await fetch("/api/"+path,{
    headers:{"X-Royal100-Version":"1","Content-Type":"application/json"},
    method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,signal,cache:"no-store",
  });
  const data=await res.json();
  if(!res.ok) {
    const e=new Failure(res.status===503&&data.code==="unavailable"?"offline":data.code);
    e.retry=Number(res.headers.get("Retry-After"))*1000;
    e.takeover=!!data.canTakeOver;
    throw e;
  }
  return data;
}
export function decode(line:string):Wire{
  const value=JSON.parse(line);
  if(!["snapshot","game","lobby","window","received","outcome","error","chatMessage","chatPage","chatError"].includes(value?.type))
    throw new Error("Invalid message");
  if(value.game && ![value.game.frame,value.game.revision,value.game.boardRevision].every(n=>Number.isSafeInteger(n)&&n>=0))
    throw new Error("Invalid revision");
  if(value.type==="chatMessage"||value.type==="chatPage"){
    const lines=value.messages;
    if(!Array.isArray(lines)||!lines.length||lines.length>50||lines.some((m:ChatLine,i:number)=>
      !Number.isSafeInteger(m.seq)||m.seq<1||(i>0&&lines[i-1].seq+1!==m.seq)||
      typeof m.sender!=="string"||typeof m.text!=="string"||[...m.text].length>500))
      throw new Error("Invalid chat page");
  }
  return value;
}
