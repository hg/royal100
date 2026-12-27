import {useLayoutEffect,useMemo,useRef,useState} from "react";
import type {Key} from "chessgroundx/types";
import {FiSend,FiVolume2,FiVolumeX} from "react-icons/fi";
import {useMessages} from "../i18n";
import {useHotkey} from "../utils/hotkeys";
import {confirmDialog} from "../utils/dialogs";
import {parseFen,parseValidMoves} from "../utils/chess";
import {answered,record} from "../game/rules";
import type {Move} from "../game/types";
import {attachBoard,type BoardMode,type BoardView} from "../pages/ChessBoard/board";
import type {BoardTheme} from "../pages/ChessBoard/board3d";
import {MoveHistory} from "../pages/ChessBoard/MoveHistory";
import {choosePromotion} from "../pages/ChessBoard/promotionDialog";
import {useSettings} from "../pages/ChessBoard/GameSettings";
import boardCss from "../pages/ChessBoard/index.module.css";
import {Account,Clocks,Description,Seat,type Props} from "./index";
import type {Game} from "./protocol";
import {ended,go} from "./connection";
import css from "./index.module.css";

function history(frames:Game[]) {
  const moves:Move[]=[],indices:number[]=[];
  for(const frame of frames){
    const b=frame.board;
    if(!b?.record)continue;
    if(b.record.moving){moves.push(record(b));indices.push(frame.frame)}
    else if(moves.length){
      moves[moves.length-1]=answered(moves.at(-1)!,b);
      indices[indices.length-1]=frame.frame;
    }
  }
  return {moves,indices};
}

function Ground({model,mode,theme}:{model:Omit<BoardView,"subscribe">;mode:BoardMode;theme:BoardTheme}){
  const element=useRef<HTMLDivElement>(null);
  const [view]=useState(()=>{
    const listeners=new Set<()=>void>();
    return { ...model,
      subscribe(f:()=>void){listeners.add(f);return ()=>listeners.delete(f)},
      sync(){for(const f of listeners)f()},
    };
  });
  useLayoutEffect(()=>attachBoard(element.current!,view,console.error,mode,theme),[view,mode,theme]);
  useLayoutEffect(()=>{Object.assign(view,model);view.sync()},[view,model]);
  return <div ref={element} className="cg-wrap"/>;
}

function Chat({state,client}:Props){
  const {online:o}=useMessages();
  const key=`royal100:mute:${state.session!.generation}:${state.game!.id}`;
  const [muted,setMuted]=useState(()=>sessionStorage.getItem(key)==="1");
  const [text,setText]=useState("");
  const log=useRef<HTMLDivElement>(null);
  const lines=muted?state.chat.filter(m=>m.sender===state.session?.alias):state.chat;
  const latest=lines.at(-1)?.seq;
  useLayoutEffect(()=>{
    if(log.current)log.current.scrollTop=0;
  },[latest]);
  const count=[...text].length;
  const disabled=state.status!=="live"||!text.trim()||count>500;
  const muteLabel=muted?o.unmute:o.mute;
  const MuteIcon=muted?FiVolumeX:FiVolume2;
  return <section className={`${css.panel} ${css.chat}`} aria-label={o.chat}>
    <header>
      <h2>{o.chat}</h2>
      <button type="button" className="icon-button" aria-label={muteLabel} title={muteLabel} onClick={()=>{
        sessionStorage.setItem(key,muted?"0":"1");
        setMuted(!muted);
      }}><MuteIcon aria-hidden="true"/></button>
    </header>
    {state.chat[0]?.seq>1&&<button disabled={state.status!=="live"}
      onClick={()=>client.chat("chatPage",{before:state.chat[0].seq})}>{o.older}</button>}
    <div className={css.log} role="log" tabIndex={0} ref={log}>
      {lines.length>0&&<div>{lines.map((m,i)=><p key={m.seq}>
        {lines[i-1]?.sender!==m.sender&&<strong>{m.sender}: </strong>}
        <bdi>{m.text}</bdi>
      </p>)}</div>}
    </div>
    <form className={css.composer} onSubmit={e=>{
      e.preventDefault();
      if(disabled)return;
      client.chat("chatSend",{text});setText("");
    }}>
      <textarea aria-label={o.message} placeholder={o.message} rows={2} value={text}
        onChange={e=>setText(e.target.value)} autoComplete="off" onKeyDown={e=>{
          if(e.key!=="Enter"||e.shiftKey||e.nativeEvent.isComposing)return;
          e.preventDefault();
          if(!e.repeat)e.currentTarget.form?.requestSubmit();
        }}/>
      <button type="submit" disabled={disabled} aria-label={o.send} title={o.send}>
        <FiSend aria-hidden="true"/>
      </button>
      <small>{count}/500</small>
    </form>
  </section>;
}

export function OnlineGame({state,client,game:g}:Props&{game:Game}){
  const {online:o,board,result:r,history:h}=useMessages();
  const [settings]=useSettings();
  const alias=state.session?.alias;
  const player=!!alias&&(alias===g.creator||alias===g.guest);
  const live=state.status==="live"&&g.status==="playing"&&player;
  const mover=live&&g[g.turn]===alias;
  const [draw,setDraw]=useState(false);
  const [index,setIndex]=useState<number>();
  const [promoting,setPromoting]=useState(false);
  const signal=useMemo(()=>new AbortController(),[g.revision,alias,live]);
  useLayoutEffect(()=>()=>signal.abort(),[signal]);
  const replay=!!ended(g);
  const frame=replay&&index!==undefined?state.frames.find(f=>f.frame===index)??g:g;
  const b=frame.board;
  const {moves,indices}=useMemo(()=>history(state.frames),[state.frames]);
  const selected=replay?indices.findLastIndex(n=>n<=frame.frame):undefined;
  const fen=useMemo(()=>b?parseFen(b.fen):undefined,[b]);
  const valid=useMemo(()=>parseValidMoves("valid_moves: "+(b?.legal??[]).join(" ")),[b]);
  const canMove=!!(mover&&!promoting&&!g.pending&&b?.legal?.length&&!state.pending.includes("move"));
  const command=(kind:string,fields={})=>client.command({kind,gameId:g.id,...fields});
  const step=(by:number)=>{if(replay)setIndex(Math.max(0,Math.min(state.frames.length-1,frame.frame+by)))};
  useHotkey("ArrowLeft",()=>step(-1));
  useHotkey("ArrowRight",()=>step(1));
  useHotkey("Q",()=>go("/online"));
  useHotkey("T",()=>{if(canMove)setDraw(!draw)});
  const resign=async()=>{
    if(live&&await confirmDialog(board.resignTitle,<p>{board.resignPrompt}</p>,signal.signal))command("resign");
  };
  useHotkey("R",()=>void resign());
  function submit(from:Key,to:Key,promotion?:string){
    if(signal.signal.aborted||!canMove||!valid?.destinations[from]?.includes(to))return;
    command("move",{from:from.replace(":","10"),to:to.replace(":","10"),promotion,offerDraw:draw,boardRevision:g.boardRevision});
    setDraw(false);
  }
  async function move(from:Key,to:Key){
    const options=valid?.promotions[from+to];
    if(options?.length){
      setPromoting(true);
      void choosePromotion(g.turn,options,signal.signal).then(letter=>submit(from,to,letter))
        .catch(()=>{}).finally(()=>setPromoting(false));
    }else submit(from,to);
    // Chessground must restore the last confirmed board immediately.
    return false;
  }
  const reason:Record<string,string>={Mate:r.checkmate,Timeout:r.timeout,Resign:r.resignation,
    Agreement:r.agreement,Stalemate:r.stalemate,FiftyMoves:r.halfMoveLimit,InsufficientMaterial:r.insufficientMaterial};
  const title=g.status==="finished"&&g.result ?
    `${g.result.side?r.win[g.result.side]:r.draw} · ${reason[g.result.reason]}`:
    g.status==="playing"?(g.pending?`${o.pending} · ${board.side[g.turn]}`:board.turn[g.turn]):o.status[g.status];
  return <div className={`${css.boardArea} board-wrap ${settings.pieces}`}>
    <div className={boardCss.layout}>
      <section className={boardCss.boardWrap} aria-label={board.label}>
        <div className={`${boardCss.board} ${settings.background} ${settings.boardMode==="3d"?boardCss.board3d:""}`}>
          <Ground mode={settings.boardMode} theme={settings.background} model={{fen,moves,currentMove:selected,canMove,isPlaying:g.status==="playing",
            destinations:canMove?valid?.destinations:{},check:b?.checkers.length?b.turn:undefined,
            bottomColor:alias&&g.black===alias?"black":"white",turnColor:b?.turn??"white",
            hint:undefined,moveChoices:undefined,move}}/>
        </div>
      </section>
      <aside className={`${boardCss.control} ${css.controls}`}>
        <section className={css.panel}>
          <h2 aria-live="polite">{title}</h2>
          <Description g={g}/>
          {g.white?<Clocks g={replay?{...frame,status:g.status}:g} sample={state.sample}/>:<p>{g.creator} · {g.guest||g.settings.opponent||o.anyone}</p>}
          {live&&g.opponentPresent!==undefined&&
            <p role="status" className={g.opponentPresent?css.present:css.absent}>
              {g.opponentPresent?o.opponentOnline:o.opponentOffline}
            </p>}
          <Seat client={client} state={state} g={g}/>
          {live&&<>
            {mover&&g.pending&&<div className={css.actions}>
              <p>{board.coronationPrompt}</p>
              {(["accept","decline"] as const).map(choice=><button key={choice} disabled={state.pending.includes("coronation")}
                onClick={()=>command("coronation",{choice,boardRevision:g.boardRevision})}>{o[choice]}</button>)}
            </div>}
            {g.offer&&<div className={css.actions}>{o.offer}
              {g[g.offer.side]!==alias&&<>
                <button onClick={()=>command("acceptDraw",{offerId:g.offer!.id})}>{o.accept}</button>
                <button onClick={()=>command("declineDraw",{offerId:g.offer!.id})}>{o.decline}</button>
              </>}
            </div>}
            {canMove&&<>
              <label><input type="checkbox" checked={draw} onChange={e=>setDraw(e.target.checked)}/> {o.draw}</label>
              <form onSubmit={e=>{
                e.preventDefault();
                const m=String(new FormData(e.currentTarget).get("action")).replaceAll("10",":");
                void move(m.slice(0,2) as Key,m.slice(2) as Key);
              }}>
                <input name="action" aria-label={board.turn[g.turn]} placeholder="a2a3" pattern="[a-j](10|[1-9])[a-j](10|[1-9])" required/>
              </form>
            </>}
            <button onClick={resign} disabled={state.pending.includes("resign")}>{board.resign}</button>
          </>}
          {replay&&b&&<>
            <strong>{frame.frame===0?o.start:`${o.replay} · ${frame.frame} / ${g.frame}`}</strong>
            {b.pending&&<span>{o.pending}</span>}
            {b.record?.action==="accept"&&<span>{o.decision.accepted}</span>}
            {b.record?.action==="decline"&&<span>{o.decision.declined}</span>}
            <input type="range" aria-label={o.replay} min="0" max={Math.max(0,state.frames.length-1)} value={frame.frame}
              onChange={e=>setIndex(+e.target.value)}/>
            <div className={css.actions}>
              <button disabled={!frame.frame} aria-label={board.previousMove} onClick={()=>step(-1)}>←</button>
              <button disabled={frame.frame>=state.frames.length-1} aria-label={board.nextMove} onClick={()=>step(1)}>→</button>
            </div>
          </>}
          <a href="/online">← {o.lobby}</a>
        </section>
        {!alias&&!replay&&<Account state={state} client={client}/>}
        {player&&g.status==="playing"&&state.status==="live"&&
          <Chat key={state.session?.generation} state={state} client={client}/>}
      </aside>
      <aside className={boardCss.history}>
        <header><h2>{h.title}</h2><span>{moves.length}</span></header>
        <MoveHistory moves={moves} detailed={false} canMove={()=>replay}
          setMove={i=>setIndex(indices[i])} current={selected}/>
      </aside>
    </div>
  </div>;
}
