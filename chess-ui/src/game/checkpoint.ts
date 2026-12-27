import { read } from "chessgroundx/fen.js";
import { boardDimensions, fens, pieces } from "../utils/consts.ts";
import { parseFen, restoreCastlingRooks } from "../utils/chess.ts";
import type { RulesEngine, RulesState } from "./engineTypes.ts";
import type { Move } from "./types.ts";
import type { SerializedState } from "./state.ts";
import { answered, current, initial, outcome, record, type Branch, type Checkpoint } from "./rules.ts";

function normalize(fen: string) {
  const [board,...fields]=fen.trim().split(/\s+/);
  const ranks=board.split("/").map(row=>row.replace(/10|[1-9]/g,n=>".".repeat(+n))
    .replace(/\.+/g,dots=>dots.length===10?"55":String(dots.length)));
  return [ranks.join("/"),...fields].join(" ");
}

function legacyAction(before:string,m:Move) {
  const board=read(before,boardDimensions).pieces;
  const promoted=board.get(m.from)?.role===pieces.pawn && m.piece.role!==pieces.pawn;
  let to=m.to;
  if (m.piece.role===pieces.king && board.get(to)?.role!==pieces.rook && (to[0]==="c" || to[0]==="h")) {
    const after=read(m.fen,boardDimensions).pieces;
    for (const [sq,p] of board)
      if (p.color===m.color && p.role===pieces.rook && after.get(sq)?.role!==pieces.rook) to=sq;
  }
  return (m.from+to+(promoted?m.piece.role[0]:"")).replaceAll(":","10");
}

// A surviving princess after a combined computer reply is ambiguous. Only
// reconstruct acceptance when both the crown and reply can be verified.
async function migrate(engine:RulesEngine,start:string,history:Move[]) {
  let minimum=0;
  for (let i=0;i<history.length;i++) {
    const m=history[i], before=history[i-1]?.fen ?? start;
    m.fen=normalize(restoreCastlingRooks(m.fen,start));
    m.action=legacyAction(before,m);
    if (m.piece.role===pieces.king) m.to=m.action.replaceAll("10",":").slice(2,4) as Move["to"];
    m.sourceVersion=1;
    const side=parseFen(m.fen).color;
    if (m.captured?.role!==pieces.queen || !parseFen(before).princess[side]) {
      delete m.coronationPosition;
      continue;
    }
    const reply=history[i+1];
    const input={position:{fen:before},actions:[m.action]};
    const capture=(await engine.replay(input,states=>!!states[1].pending))?.[1];
    if (capture) {
      const captured=record(capture);
      if (m.fen===capture.fen && !reply) {
        history[i]={...captured,sourceVersion:1};
        continue;
      }
      const combined=m.fen===capture.fen && reply;
      for (const choice of ["accept","decline"]) {
        if (combined && choice==="decline") break;
        const actions=[m.action,choice];
        if (combined) actions.push(legacyAction(m.fen,reply));
        const expected=combined?normalize(reply.fen):m.fen;
        const line=await engine.replay({...input,actions},states=>states.at(-1)?.fen===expected);
        if (line) {
          history[i]={...answered(captured,line[2]),sourceVersion:1};
          break;
        }
      }
      if (history[i].decision) continue;
    }
    if (!reply) throw new Error("Cannot reconstruct pending coronation");
    m.coronationPosition ??= `${before} moves ${m.action}`;
    minimum=i+2;
  }
  return minimum;
}

export async function rebuild(
  engine: RulesEngine, start: string, history: Move[], saved?: Checkpoint, minimum = 0,
  allowPastInsufficientMaterial = false
): Promise<Branch> {
  const last=history.at(-1);
  if (last?.sourceVersion===1 && last.coronationPosition && !last.decision) {
    const before=history.at(-2)?.fen ?? start;
    const line=await engine.replay({position:{fen:before},actions:[last.action!]},s=>s[1].fen===last.fen && !!s[1].pending);
    if (!line) throw new Error("Missing capture context");
    history[history.length-1]={...record(line[1]),sourceVersion:1};
  }
  const count=history.length;
  const first=saved?.basePly ?? Math.max(minimum,count-1-parseFen(last?.fen ?? start).halfMoves);
  for (let basePly=first;basePly<=count;basePly++) {
    const base=history[basePly-1];
    if (base?.decision==="pending") break;
    const fen=base?.fen ?? start;
    const actions:string[]=[];
    const expected=[{fen,pending:false}];
    for (const m of history.slice(basePly)) {
      actions.push(m.action!);
      expected.push({fen:m.capture?.fen ?? m.fen,pending:!!m.decision});
      if (m.decision && m.decision!=="pending") {
        actions.push(m.decision==="accepted"?"accept":"decline");
        expected.push({fen:m.fen,pending:false});
      }
    }
    if (saved && (saved.position.pending || saved.position.fen!==fen || JSON.stringify(actions)!==JSON.stringify(saved.actions))) break;
    const checkpoint={position:{fen},basePly,actions};
    const states=await engine.replay(checkpoint,(states:RulesState[])=>states.every((s,i)=>
      s.fen===expected[i].fen && !!s.pending===expected[i].pending),allowPastInsufficientMaterial);
    if (states) return {checkpoint,states};
    if (saved || history.slice(basePly).some(m=>m.sourceVersion!==1)) break;
  }
  throw new Error("Saved replay does not match the recorded boards");
}

export async function restore(engine:RulesEngine,save:SerializedState) {
  const history=structuredClone(save.moves);
  const start=normalize(save.config.fen || fens.start);
  const minimum=save.version===1?await migrate(engine,start,history):0;
  const branch=history.length || save.version===2 ? await rebuild(engine,start,history,save.replayCheckpoint,minimum,true)
    : await initial(engine,start);
  const result=outcome(current(branch));
  let state=save.state;
  if (state.state==="Playing" && result) state=result;
  if (save.version===1 && state.state==="Draw" && state.reason==="Stalemate" && result?.state==="Win") {
    state=result;
    if (history.length) history.at(-1)!.mate=true;
  }
  return {branch,history,state,start};
}
