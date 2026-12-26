import {api,decode,Failure,nonce} from "./protocol.ts";
import type {Admission,ChatLine,Command,Game,ID,Lobby,Lookup,Outcome,Session,View,Wire} from "./protocol.ts";

export function go(path:string) {
  history.pushState(null,"",path);
  dispatchEvent(new PopStateEvent("popstate"));
}
export function ended(game?:Game){return game && ["finished","void","canceled"].includes(game.status)}
type State={
  chat:ChatLine[];
  session?:Session;game?:Game;lobby?:Lobby;frames:Game[];sample:number;
  status:"connecting"|"live"|"record"|"replaced"|"reload_required"|"unavailable";
  error?:string;takeover?:boolean;pending:string[];changing?:boolean;
};
type Pending={command:Command & {type:"command";id:ID};generation:number};
const blank:State={frames:[],chat:[],sample:0,status:"connecting",pending:[]};

// Exactly one owner per mounted online screen tree. A live view switch keeps
// the socket, but invalidates all outstanding reads for the previous target.
export class Connection {
  private state=blank;
  private listeners=new Set<()=>void>();
  get=()=>this.state;
  subscribe=(f:()=>void)=>{this.listeners.add(f);return ()=>{this.listeners.delete(f)}};
  private set(patch:Partial<State>){
    this.state={...this.state,...patch};
    for(const f of this.listeners) f();
  }
  private view:View={generation:0,gameId:null};
  private socket?:WebSocket;
  private handles:string[]=[];
  private window="";
  private pending=new Map<string,Pending>();
  private timer?:number;
  private life=new AbortController();
  private channel?:BroadcastChannel;
  private synced=false;
  private disposed=true;
  private attempt=0;
  private loaded=0;
  private backoff=500;

  mount(){
    this.disposed=false;
    if (typeof BroadcastChannel !== "undefined") {
      this.channel=new BroadcastChannel("royal100-session");
      this.channel.onmessage=()=>this.refresh(true);
    }
    const visible=()=>{if(document.visibilityState==="visible"&&this.state.status!=="replaced")this.refresh()};
    document.addEventListener("visibilitychange",visible);
    return ()=>{
      this.disposed=true;
      this.channel?.close();
      document.removeEventListener("visibilitychange",visible);
      this.invalidate();
    };
  }
  private close(){
    const ws=this.socket;
    this.socket=undefined;
    this.synced=false;
    if(ws){ws.onmessage=ws.onopen=ws.onclose=null;ws.close()}
  }
  private invalidate(){
    this.attempt++;
    this.life.abort();
    this.life=new AbortController();
    clearTimeout(this.timer);
    this.close();
  }
  private resetPrivate(){
    this.pending.clear();
    this.handles=[];
    this.set({session:undefined,lobby:undefined,pending:[],game:undefined,frames:[],chat:[]});
  }
  refresh=(replace=false)=>{
    if(this.disposed||this.state.status==="reload_required")return;
    if(replace)this.resetPrivate();
    this.invalidate();
    this.open(this.view.gameId);
  };
  open(id:string|null,takeover=false){
    if(this.disposed||this.state.status==="reload_required")return;
    const switched=id!==this.view.gameId;
    this.view={gameId:id,generation:this.view.generation+1};
    const live=this.synced && this.socket?.readyState===WebSocket.OPEN;
    this.synced=false;
    clearTimeout(this.timer);
    this.life.abort();
    this.life=new AbortController();
    if(!live)this.close();
    if(switched)this.set({game:undefined,frames:[],error:undefined,chat:[]});
    this.set({status:"connecting",takeover:false});
    this.loaded=0;
    const signal=this.life.signal;
    void this.connect(signal,!!live,takeover).catch(e=>{if(!signal.aborted)this.failed(e)});
  }
  private failed(e:unknown){
    if(this.disposed)return;
    const error=e instanceof Failure?e.message:"offline";
    this.invalidate();
    if(error==="reload_required"||error==="unavailable"&&this.view.gameId){this.set({status:error});return}
    if(error==="stale_handle")this.handles=[];
    const takeover=e instanceof Failure&&e.takeover;
    this.set({status:"connecting",takeover,error:error==="refresh_game"||error==="stale_handle"?undefined:error});
    if(!takeover){
      this.timer=window.setTimeout(()=>this.open(this.view.gameId),e instanceof Failure&&e.retry||this.backoff);
      this.backoff=Math.min(8000,this.backoff*2);
    }
  }
  private async connect(signal:AbortSignal,live:boolean,takeover:boolean){
    const view=this.view,id=view.gameId;
    if(id){
      const {game,frames}=await api<Lookup>("games/"+id,signal);
      signal.throwIfAborted();
      this.set({game,frames,sample:performance.now()});
      this.loaded=frames.length;
      if(game.board)this.loadThrough(game.frame);
      if(ended(game)){
        for(const [key,p] of this.pending)if(p.command.gameId===id)this.pending.delete(key);
        this.close();this.set({status:"record",chat:[],error:undefined,pending:[...this.pending.values()].map(p=>p.command.kind)});return;
      }
    }
    if(live&&this.socket?.readyState===WebSocket.OPEN){
      this.socket.send(JSON.stringify({type:"view",view}));
      this.watch();
      return;
    }
    const session=await navigator.locks.request("royal100-session", {signal},()=>api<Session>("session/recover",signal,{}));
    signal.throwIfAborted();
    if(this.state.session&&this.state.session.generation!==session.generation){
      this.resetPrivate();
      if(id){this.set({session});this.open(id);return}
    }
    this.set({session});
    const ticket=await api<Admission>("ws-admissions",signal,{view,handles:takeover?[]:this.handles,takeOver:takeover});
    signal.throwIfAborted();
    this.handles=[ticket.matched,ticket.proposed].filter(Boolean) as string[];
    const url=new URL("/ws",location.href);url.protocol=location.protocol==="https:"?"wss:":"ws:";
    const socket=this.socket=new WebSocket(url,["royal100","ticket."+ticket.ticket]);
    const attempt=++this.attempt;
    socket.onopen=()=>{if(!signal.aborted)socket.send(JSON.stringify({type:"view",view}))};
    socket.onmessage=e=>{
      if(attempt!==this.attempt||socket!==this.socket)return;
      try{this.message(decode(e.data),ticket.proposed)}catch(e){this.failed(e)}
    };
    socket.onclose=e=>{
      if(socket!==this.socket)return;
      if(e.reason==="replaced"){this.invalidate();this.set({status:"replaced",chat:[]});return}
      if(e.reason==="revoked")this.resetPrivate();
      this.failed(new Error());
    };
    this.watch();
  }
  private watch(){
    this.timer=window.setTimeout(()=>this.failed(new Error()),5000);
  }
  private loadThrough(through:number){
    const signal=this.life.signal,id=this.view.gameId;
    const start=this.loaded;
    if(!id||through<start)return;
    this.loaded=through+1;
    void (async()=>{
      for(let after=start-1;after<through;){
        const {frames}=await api<Lookup>(`games/${id}/frames?after=${after}&through=${through}`,signal);
        signal.throwIfAborted();
        if(!frames.length)throw new Error("Missing frames");
        const merged=new Map([...frames,...this.state.frames].map(f=>[f.frame,f]));
        this.set({frames:[...merged.values()].sort((a,b)=>a.frame-b.frame)});
        after=frames.at(-1)!.frame;
      }
    })().catch(e=>{if(!signal.aborted)this.failed(e)});
  }
  private message(m:Wire,proposed?:string){
    if("view" in m&&(m.view.generation!==this.view.generation||m.view.gameId!==this.view.gameId))return;
    switch(m.type){
      case "error":throw new Failure(m.code);
      case "chatError":{
        if(m.code==="busy"&&m.operation!=="chatSend"){
          const signal=this.life.signal;
          window.setTimeout(()=>{if(!signal.aborted)this.catchUp()},500);
        }else this.set({error:m.code});
        return;
      }
      case "chatPage":
      case "chatMessage":{
        if(!this.synced||this.state.game?.status!=="playing")return;
        const last=this.state.chat.at(-1)?.seq??0;
        if(!m.older&&(last||m.type==="chatMessage")&&m.messages[0].seq>last+1){this.catchUp();return}
        if(m.older&&m.messages.at(-1)!.seq+1!==this.state.chat[0]?.seq)return;
        const lines=new Map([...this.state.chat,...m.messages].map(item=>[item.seq,item]));
        this.set({chat:[...lines.values()].sort((a,b)=>a.seq-b.seq)});
        if(!m.older&&m.type==="chatPage")this.chat("chatAck",{after:m.messages.at(-1)!.seq});
        return;
      }
      case "snapshot":{
        if(m.session!==this.state.session?.generation){this.refresh(true);return}
        clearTimeout(this.timer);
        this.synced=true;
        this.backoff=500;
        this.handles=proposed?[proposed]:[];
        this.window=m.window;
        this.set({game:m.game,lobby:m.lobby,sample:performance.now(),status:"live",error:undefined,
          chat:m.game?.status==="playing"?this.state.chat:[]});
        if(m.game?.board)this.loadThrough(m.game.frame);
        this.catchUp();
        for(const p of this.pending.values())this.send(p);
        return;
      }
      case "lobby":if(this.synced)this.set({lobby:m.lobby});return;
      case "window":this.window=m.window;return;
      case "received":return;
      case "outcome":this.resolve(m.outcome);return;
      case "game":{
        if(!this.synced||m.game.id!==this.view.gameId)return;
        const game=this.state.game;
        const rev=game?.revision??0;
        if(m.game.revision<rev)return;
        if(m.game.revision===rev){
          // Board presence can change without a move or a new clock sample.
          const {opponentPresent}=m.game;
          if(game&&opponentPresent!==undefined&&opponentPresent!==game.opponentPresent)
            this.set({game:{...game,opponentPresent}});
          return;
        }
        if(m.game.revision!==rev+1){this.refresh();return}
        const started=this.state.game?.status!=="playing";
        this.set({game:m.game,sample:performance.now(),chat:m.game.status==="playing"?this.state.chat:[]});
        if(started)this.catchUp();
        if(m.game.board)this.loadThrough(m.game.frame);
        if(ended(m.game)){
          this.close();this.open(this.view.gameId);
        }
      }
    }
  }
  private catchUp(){
    const {session,game,chat}=this.state;
    if(game?.status==="playing"&&session?.alias&&[game.creator,game.guest].includes(session.alias))
      this.chat("chatPage",{after:chat.at(-1)?.seq??0});
  }
  chat(type:"chatPage"|"chatSend"|"chatAck",fields:object){
    if(type==="chatSend")this.set({error:undefined});
    if(this.synced)this.socket?.send(JSON.stringify({type,view:this.view,...fields}));
  }
  private send(p:Pending){
    if(this.synced&&this.pending.get(p.command.id.nonce)===p)this.socket?.send(JSON.stringify(p.command));
  }
  command=(body:Command)=>{
    if(!this.synced||!this.state.session?.alias||this.state.pending.includes(body.kind))return;
    const id={window:this.window,nonce:nonce()};
    const p:Pending={command:{type:"command",...body,id},generation:this.view.generation};
    this.pending.set(id.nonce,p);
    this.set({pending:[...this.state.pending,body.kind],error:undefined});
    this.send(p);
  };
  private resolve(o:Outcome){
    const p=this.pending.get(o.id.nonce);
    if(!p||p.command.id.window!==o.id.window)return;
    if(o.code==="busy"){window.setTimeout(()=>this.send(p),o.retryAfterMs??500);return}
    this.pending.delete(o.id.nonce);
    this.set({pending:this.state.pending.filter(k=>k!==p.command.kind)});
    if(o.code!=="ok"){
      this.set({error:o.code});
      if(o.code==="request_expired")this.refresh();
      return;
    }
    if(p.generation!==this.view.generation&&this.view.gameId!==null)return;
    if(["join","create"].includes(p.command.kind)&&o.gameId!==this.view.gameId)go("/game/"+o.gameId);
    else if(p.command.kind==="cancel"&&this.view.gameId)go("/online");
  }
  change=async(operation:string,alias="",password="")=>{
    if(this.state.changing||!this.synced)return;
    const generation=this.state.session?.generation;
    this.set({changing:true,error:undefined});
    try{
      await navigator.locks.request("royal100-session",async()=>{
        const post=<T>(op:string,data:object)=>api<T>("session/"+op,undefined,data);
        const current=await post<Session>("recover",{});
        if(current.generation!==generation)throw new Failure("session_changed");
        if(operation==="sign-out") await post("sign-out",{generation});
        else{
          const {attempt}=await post<{attempt:string}>("prepare",{operation,generation});
          await post("activate",{attempt,alias,password});
        }
      });
      this.channel?.postMessage("change");this.refresh(true);
    }catch(e){
      if(e instanceof Failure && e.message==="reload_required")this.failed(e);
      else if(e instanceof Failure && e.message!=="session_changed")this.set({error:e.message});
      else this.refresh(true);
    }finally{this.set({changing:false})}
  };
}
