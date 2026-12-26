import type { Piece } from "chessgroundx/types";
import { parseBestMove, parseFen, parseValidMoves } from "../utils/chess.ts";
import type { BestMove, Replay, RulesEngine, RulesState } from "./engineTypes.ts";
import type { Position } from "./position.ts";
import type { Move, GameState } from "./types.ts";

export interface Checkpoint extends Replay {
  basePly: number;
}

export interface Branch {
  checkpoint: Checkpoint;
  states: RulesState[];
}

export function current(branch: Branch) {
  return branch.states.at(-1)!;
}

export function token(move: BestMove) {
  return (move.from + move.to + (move.promotion || "")).replaceAll(":", "10");
}

export function fallback(state: RulesState, suggestion?: BestMove) {
  return suggestion && state.legal.includes(token(suggestion)) ? suggestion
    : parseBestMove("bestmove " + state.legal[0]);
}

export function view(state: RulesState): Position {
  return {
    fen: parseFen(state.fen), command: state.fen,
    check: state.checkers.length ? state.turn : undefined,
    validMoves: parseValidMoves("valid_moves: "+state.legal.join(" ")),
  };
}

export function outcome(state: RulesState): GameState | undefined {
  const r = state.result;
  return r?.state === "Draw" && r.reason === "FiftyMoves" ? {state:"Draw",reason:"HalfMoves"}
    : r?.state === "Draw" ? {state:"Draw",reason:"Stalemate"} : r ?? undefined;
}

export function record(state: RulesState): Move {
  const data = state.record!;
  const { from, to } = parseBestMove("bestmove "+data.action)!;
  function piece(letter: string): Piece {
    return {color:letter.toLowerCase()===letter?"black":"white",role:`${letter.toLowerCase()}-piece` as Piece["role"]};
  }
  const moving = piece(data.moving!);
  const check = !!state.checkers.length;
  return {
    from,to,action:data.action,check,color:moving.color,fen:state.fen,
    mate:state.result?.reason==="Mate",
    piece:data.promotion ? {...piece(data.promotion),color:moving.color,promoted:true} : moving,
    captured:data.captured ? piece(data.captured) : undefined,
    ...(state.pending && {
      capture:{fen:state.fen,check}, decision:"pending" as const,
      coronationPosition:`${state.pending.before} moves ${data.action}`,
    }),
  };
}

export function answered(move: Move, state: RulesState): Move {
  return {...move, decision:state.record?.action==="accept"?"accepted":"declined",
    fen:state.fen,check:!!state.checkers.length,mate:state.result?.reason==="Mate"};
}

export function same(a: RulesState,b: RulesState) {
  return a.fen === b.fen && a.pending?.before === b.pending?.before && a.pending?.capture === b.pending?.capture;
}

export async function advance(engine: RulesEngine, branch: Branch, action: string, ply: number) {
  const checkpoint = {...branch.checkpoint,actions:[...branch.checkpoint.actions,action]};
  const states = await engine.replay(checkpoint, list => branch.states.every((state,i)=>same(state,list[i])));
  if (!states) return;
  const last = states.at(-1)!;
  if (last.halfMoves===0 && !["accept","decline"].includes(action)) {
    const {fen,pending} = current(branch);
    return {checkpoint:{basePly:ply,position:{fen,pending},actions:[action]},states:states.slice(-2)};
  }
  return {checkpoint,states};
}

export async function initial(engine: RulesEngine, fen: string, basePly = 0): Promise<Branch> {
  const checkpoint = {basePly,position:{fen},actions:[]};
  const states = await engine.replay(checkpoint,()=>true);
  if (!states) throw new Error("Invalid position");
  checkpoint.position.fen = states[0].fen;
  return {checkpoint,states};
}
