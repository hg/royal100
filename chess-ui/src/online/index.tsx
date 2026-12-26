import {useEffect,useLayoutEffect,useState,useSyncExternalStore} from "react";
import {FaChessKnight} from "react-icons/fa";
import {LanguageSelector} from "../components/LanguageSelector";
import {useMessages} from "../i18n";
import {Connection} from "./connection";
import {api,type Leader,type Listing,type Settings,type Outcome} from "./protocol";
import {OnlineGame} from "./OnlineGame";
import {Home} from "../pages/Home";
import css from "./index.module.css";

export type Props={client:Connection;state:ReturnType<Connection["get"]>};
export function Online({id,home}:{id:string|null;home:boolean}){
  const [client]=useState(()=>new Connection());
  const state=useSyncExternalStore(client.subscribe,client.get);
  useLayoutEffect(()=>client.mount(),[client]);
  useLayoutEffect(()=>client.open(id),[client,id]);
  const {online:o,appName}=useMessages();
  if(home)return <Home state={state}/>;
  const error=o.errors[state.error as keyof typeof o.errors]||o.error;
  return <main className={css.screen}>
    <header className={css.header}>
      <a href="/" className={css.brand}><FaChessKnight/>{appName}</a>
      <div className={css.status} role="status">
        {state.session?.alias&&<strong title={state.session.alias}>{state.session.alias}</strong>}
        <span className={state.status==="live"?css.present:undefined}>{o[state.status]}</span>
      </div>
      <nav><a href="/online">{o.lobby}</a><a href="/?play=offline">{o.offline}</a><LanguageSelector/></nav>
      <div className={css.connectionNotice}>
        {state.status==="reload_required"&&<button onClick={()=>location.reload()}>{o.reload}</button>}
        {state.status==="replaced"&&<button onClick={()=>client.refresh(true)}>{o.retry}</button>}
        {state.takeover&&<button onClick={()=>client.open(id,true)}>{o.takeover}</button>}
        {state.error&&<span role="alert">{error}</span>}
      </div>
    </header>
    {id?state.game?.id===id&&<OnlineGame key={id} state={state} client={client} game={state.game}/>:
      <Lobby state={state} client={client}/>}
  </main>;
}

export function Account({client,state}:Props){
  const {online:o,cancel}=useMessages();
  const [op,setOp]=useState("");
  const a=state.session;
  useEffect(()=>setOp(""),[a?.generation]);
  const locked=state.changing||state.status!=="live";
  return <section className={css.panel}>
    <h2>{a?.alias||o.title}</h2>
    <p>{o.fair}</p>
    {a?.alias&&!a.registered&&<p>{o.warning}</p>}
    {op?<form onSubmit={e=>{
      e.preventDefault();
      const fields=new FormData(e.currentTarget);
      void client.change(op,String(fields.get("alias")||""),String(fields.get("password")));
    }}>
      {op==="sign-in"&&<label>{o.alias}<input name="alias" autoComplete="username" required/></label>}
      <label>{o.password}<input type="password" name="password" required minLength={8} maxLength={128}
        autoComplete={op==="sign-in"?"current-password":"new-password"}/></label>
      <div><button className="primary" disabled={locked}>{op==="sign-in"?o.signIn:o.register}</button>
      <button type="button" onClick={()=>setOp("")}>{cancel}</button></div>
    </form>:<div className={css.actions}>
      {!a?.alias&&<button className="primary" disabled={locked} onClick={()=>client.change("guest")}>{o.guest}</button>}
      {!a?.registered&&<button disabled={locked} onClick={()=>setOp("register")}>{o.register}</button>}
      <button disabled={locked} onClick={()=>setOp("sign-in")}>{o.signIn}</button>
      {a?.alias&&<button disabled={locked} onClick={()=>client.change("sign-out")}>{o.signOut}</button>}
    </div>}
  </section>;
}

function Limit({outcome}:{outcome?:Outcome}){
  const {online:o}=useMessages();
  return outcome?.code==="game_limit"?<p role="alert">{o.limit} · {outcome.scope==="host"?o.host:o.account} · {outcome.maximum}</p>:null;
}
function Create({client,state}:Props){
  const {online:o,setup}=useMessages();
  const [preset,setPreset]=useState("10+10");
  const limit=state.lobby?.create;
  return <form className={css.panel} onSubmit={e=>{
    e.preventDefault();
    const settings=Object.fromEntries(new FormData(e.currentTarget)) as Settings;
    client.command({kind:"create",settings});
  }}>
    <h2>{o.create}</h2>
    <label>{o.opponent}<input name="opponent" placeholder={o.anyone} maxLength={32}/></label>
    <label>{o.position}<select name="variant"><option value="standard">{o.standard}</option><option value="960">Royal 960</option></select></label>
    <label>{setup.playAs}<select name="color" defaultValue="random">{(["random","white","black"] as const).map(c=>
      <option key={c} value={c}>{setup.sides[c]}</option>)}</select></label>
    <label>{setup.timeControl}<select name="preset" value={preset} onChange={e=>setPreset(e.target.value)}>
      {["5+0","10+10","30+20","correspondence"].map(p=><option key={p} value={p}>{p==="correspondence"?o.correspondence:p}</option>)}
    </select></label>
    {preset==="correspondence"&&<p>{o.notice}</p>}
    <Limit outcome={limit}/>
    <button className="primary" disabled={state.status!=="live"||!!limit?.code||state.pending.includes("create")}>{o.create}</button>
  </form>;
}

export function Clocks({g,sample}:{g:Listing;sample?:number}){
  const {board,online:o}=useMessages();
  const [clock,setClock]=useState(()=>performance.now());
  const [base]=useState(()=>performance.now());
  useEffect(()=>{
    if(g.status!=="playing")return;
    const timer=setInterval(()=>setClock(performance.now()),250);
    return ()=>clearInterval(timer);
  },[g.status]);
  function display(ms:number){
    const seconds=Math.max(0,Math.ceil(ms/1000));
    const minutes=Math.floor(seconds/60);
    const pad=(n:number)=>String(n).padStart(2,"0");
    return `${minutes>=60?`${Math.floor(minutes/60)}:`:""}${pad(minutes%60)}:${pad(seconds%60)}`;
  }
  return <div className={css.clocks}>{(["white","black"] as const).map((side,i)=>{
    const active=g.turn===side&&g.status==="playing";
    const time=active?g.deadline-g.serverTime-Math.max(0,clock-(sample??base)):g.remaining[i];
    return <div key={side} className={active?css.active:""}><span>{board.side[side]} · {g[side]}</span>
      <strong>{display(time)}</strong>{active&&time<=0&&<small>{o.zero}</small>}</div>;
  })}</div>;
}
export function Seat({client,state,g}:{g:Listing}&Props){
  const {online:o,cancel}=useMessages();
  const alias=state.session?.alias;
  if(!alias||!["open","waiting"].includes(g.status))return null;
  if(g.creator===alias||g.guest===alias)return <button disabled={state.status!=="live"||state.pending.includes("cancel")}
    onClick={()=>client.command({kind:"cancel",gameId:g.id})}>{cancel}</button>;
  if(g.status!=="open"||g.settings.opponent&&alias!==g.settings.opponent)return null;
  const listing=state.lobby?.games.find(item=>item.id===g.id);
  if(!listing?.present)return <span>{o.away}</span>;
  return <>
    {g.settings.preset==="correspondence"&&<small>{o.notice}</small>}
    <Limit outcome={state.lobby?.join}/>
    <button className="primary" disabled={state.status!=="live"||!!state.lobby?.join.code||state.pending.includes("join")}
      onClick={()=>client.command({kind:"join",gameId:g.id})}>{o.join}</button>
  </>;
}
export function Description({g}:{g:Listing}){
  const {online:o,setup}=useMessages();
  const s=g.settings;
  return <p><strong>{s.preset==="correspondence"?o.correspondence:s.preset}</strong> · {s.variant==="960"?"Royal 960":o.standard} · {setup.sides[s.color]}</p>;
}
function Row({g,client,state}:{g:Listing}&Props){
  const {online:o}=useMessages();
  const alias=state.session?.alias;
  const mine=alias&&(g.creator===alias||g.guest===alias);
  const turn=g.status==="playing"&&g[g.turn]===alias;
  return <article className={`${css.row} ${turn?css.turn:""}`}>
    <div><h3>{g.creator} · {g.guest||g.settings.opponent||o.anyone}</h3>
      <Description g={g}/><span>{o.status[g.status]}{turn&&` · ${o.yourMove}`}{g.pending&&` · ${o.pending}`}</span>
    </div>
    {g.white&&<Clocks key={g.serverTime} g={g}/>}
    <div className={css.actions}>
      <Seat g={g} client={client} state={state}/>
      <a href={`/game/${g.id}`}>{g.status==="finished"?o.replay:mine?o.openGame:o.watch} →</a>
    </div>
  </article>;
}

function Archive(props:Props){
  const {online:o}=useMessages();
  const [alias,setAlias]=useState("");
  const [query,setQuery]=useState({alias:"",before:""});
  const [games,setGames]=useState<Listing[]>([]);
  const [before,setBefore]=useState("");
  const [error,setError]=useState(false);
  useEffect(()=>{
    const abort=new AbortController();
    api<{games:Listing[];before:string}>("archive?"+new URLSearchParams(query),abort.signal).then(data=>{
      if(abort.signal.aborted)return;
      setGames(prev=>query.before?[...prev,...data.games]:data.games);
      setBefore(data.before);setError(false);
    }).catch(()=>{if(!abort.signal.aborted)setError(true)});
    return ()=>abort.abort();
  },[query]);
  return <section className={css.panel}>
    <h2>{o.archive}</h2>
    <form className={css.actions} onSubmit={e=>{e.preventDefault();setQuery({alias,before:""})}}>
      <input value={alias} aria-label={o.alias} placeholder={o.alias} onChange={e=>setAlias(e.target.value)}/>
      <button>{o.search}</button>
    </form>
    {error?<p>{o.error}</p>:games.length?games.map(g=><Row key={g.id} {...props} g={g}/>):<p>{o.empty}</p>}
    {before&&<button onClick={()=>setQuery({...query,before})}>{o.more}</button>}
  </section>;
}
function Leaderboard(){
  const {online:o}=useMessages();
  const [leaders,setLeaders]=useState<Leader[]>();
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    api<Leader[]>("leaderboard",controller.signal).then(rows=>{
      if(!controller.signal.aborted)setLeaders(rows);
    }).catch(()=>{if(!controller.signal.aborted)setFailed(true)});
    return ()=>controller.abort();
  },[]);
  return <section className={css.panel}>
    <h2>{o.leaderboard}</h2>
    {failed?<p role="alert">{o.error}</p>:leaders&&(
      leaders.length?<table className={css.leaders}>
        <thead><tr><th>{o.rank}</th><th>{o.alias}</th><th>{o.wins}</th></tr></thead>
        <tbody>{leaders.map(row=><tr key={row.alias}>
          <td>{row.rank}</td><td>{row.alias}</td><td>{row.wins}</td>
        </tr>)}</tbody>
      </table>:<p>{o.noWins}</p>
    )}
  </section>;
}
function Lobby(props:Props){
  const {online:o}=useMessages();
  const {session,lobby}=props.state;
  const [tab,setTab]=useState("lobby");
  return <div className={css.lobby}>
    <aside>
      <Account {...props}/>
      {!!session?.alias&&<Create {...props}/>}
    </aside>
    <div>
      <nav>{(["lobby","archive","leaderboard"] as const).map(key=>
        <button key={key} aria-pressed={tab===key} onClick={()=>setTab(key)}>{o[key]}</button>)}</nav>
      {tab==="leaderboard"?<Leaderboard/>:tab==="archive"?<Archive {...props}/>:<>
        {!!lobby?.mine.length&&<section className={css.panel}><h2>{o.mine}</h2>
          {lobby.mine.map(g=><Row {...props} key={g.id} g={g}/>)}</section>}
        <section className={css.panel}><h2>{o.games}</h2>
          {lobby?.games.length?lobby.games.map(g=><Row {...props} key={g.id} g={g}/>):<p>{o.empty}</p>}
        </section>
      </>}
    </div>
  </div>;
}
