import type { Color, FEN, Key } from "chessgroundx/types";
import { read } from "chessgroundx/fen.js";
import { boardDimensions } from "./consts.ts";
import { enginePositionToBoard } from "./interop.ts";
import { ScoreType } from "../game/engineTypes.ts";
import type { BestChoice, BestMove, Fen, Score, ValidMoves } from "../game/engineTypes.ts";

export { ScoreType };
export type { BestMove, Score };

const reWs = /\s+/;

export function randomColor(): Color {
  return Math.random() <= 0.5 ? "white" : "black";
}

export function validateFen(fen: string) {
  const { pieces } = read(fen, boardDimensions);
  // TODO: грубая проверка, доработать
  let hasWhite = false,
    hasBlack = false;

  for (const piece of pieces.values()) {
    if (piece.color === "black") {
      hasBlack = true;
    }
    if (piece.color === "white") {
      hasWhite = true;
    }
    if (hasWhite && hasBlack) {
      return true;
    }
  }

  return false;
}

export interface PieceMove {
  from: string;
  to: string;
  promotion?: string;
}

const reMove = /\b[KQ]?([a-j](?:10|[1-9]))([a-j](?:10|[1-9]))([a-z]?)\b/g;

export function parseMoves(data: string): PieceMove[] {
  const moves = data.matchAll(reMove);
  const result: PieceMove[] = [];

  for (const [, from, to, promotion] of moves) {
    result.push({
      from: enginePositionToBoard(from),
      to: enginePositionToBoard(to),
      promotion,
    });
  }

  return result;
}

const reOne = /1{2,9}/g;

export function compressPieces(pieces: string): string {
  return pieces.replaceAll(reOne, (sub) => sub.length.toString());
}

export function parseFen(fen: string): Fen {
  const [pieces, color, castling, princess, enPassant, halfMoves, fullMoves] =
    fen.trim().split(reWs);

  return {
    to: fen,
    pieces: compressPieces(pieces),
    color: color === "w" ? "white" : "black",
    castling,
    princess: {
      white: princess.includes("S"),
      black: princess.includes("s"),
    },
    enPassant:
      enPassant === "-" || enPassant.length !== 4
        ? undefined
        : {
            from: enPassant.substring(0, 2) as Key,
            to: enPassant.substring(2, 4) as Key,
          },
    halfMoves: Number(halfMoves),
    fullMoves: Number(fullMoves),
  };
}

export function fixBoardFen(fen: FEN): FEN {
  // The engine reads empty ranks one digit at a time.
  return fen.replaceAll("10", "55");
}

export function fenToString(f: Fen): string {
  return [
    f.pieces,
    f.color[0],
    f.castling,
    (f.princess.white ? "S" : "") + (f.princess.black ? "s" : "") || "-",
    f.enPassant ? f.enPassant.from + f.enPassant.to : "-",
    f.halfMoves,
    f.fullMoves,
  ].join(" ");
}

function homeRank(placement: string, white: boolean): string {
  const ranks = placement.split("/");
  return ranks[white ? ranks.length - 1 : 0].replace(/10|[1-9]/g, (empty) => ".".repeat(Number(empty)));
}

// Older saves wrote KQkq even when an extra rook had moved outside the eligible
// rook. While a right survives, its rook stays on the starting square.
export function restoreCastlingRooks(position: string, startFen: string): string {
  const [placement, , rights] = position.trim().split(reWs, 3);
  if (!/[KQkq]/.test(rights)) {
    return position;
  }
  const [startPlacement, , startRights] = startFen.trim().split(reWs, 3);
  const castling = rights.replace(/[KQkq]/g, (right) => {
    const white = right === right.toUpperCase();
    const kingSide = right.toUpperCase() === "K";
    const rook = white ? "R" : "r";
    const files = white ? "ABCDEFGHIJ" : "abcdefghij";
    const startRank = homeRank(startPlacement, white);
    const king = startRank.indexOf(white ? "K" : "k");
    const startRight = [...startRights].find((token) => {
      const file = files.indexOf(token);
      return token === right || (file >= 0 && (file > king) === kingSide);
    });
    if (!startRight) {
      return right;
    }
    const outerRook = (rank: string) => kingSide ? rank.lastIndexOf(rook) : rank.indexOf(rook);
    const eligible = startRight === right ? outerRook(startRank) : files.indexOf(startRight);
    const rank = homeRank(placement, white);
    return rank[eligible] === rook && eligible !== outerRook(rank) ? files[eligible] : right;
  });
  return castling === rights ? position : position.replace(/^(\s*\S+\s+[wb]\s+)\S+/, `$1${castling}`);
}

export function parseCheckersResponse(data: string): Key[] | undefined {
  const prefix = "checkers:";

  if (!data.startsWith(prefix)) {
    return undefined;
  }

  const body = data.slice(prefix.length).trim();
  const matches = body.matchAll(/\b([a-j](?:10|[1-9]))\b/g);
  const keys: Key[] = [];

  for (const [, key] of matches) {
    keys.push(enginePositionToBoard(key));
  }

  return keys;
}

export function parseFenResponse(data: string): string | undefined {
  const prefix = "fen: ";

  if (data.startsWith(prefix) && data.length > prefix.length) {
    return data.slice(prefix.length);
  }

  return undefined;
}

export function parseValidMoves(data: string): ValidMoves | undefined {
  const prefix = "valid_moves:";

  if (!data.startsWith(prefix)) {
    return undefined;
  }

  const moves = data.slice(prefix.length).trim();
  const result: ValidMoves = { promotions: {}, destinations: {} };
  if (moves === "mate") {
    return { ...result, mate: true };
  }
  if (moves === "insufficient_material") {
    return { ...result, insufficientMaterial: true };
  }

  for (const { from, to, promotion } of parseMoves(moves)) {
    result.destinations[from] = result.destinations[from] || [];
    if (!result.destinations[from].includes(to as Key)) {
      result.destinations[from].push(to as Key);
    }

    if (promotion) {
      const fromTo = from + to;
      result.promotions[fromTo] = result.promotions[fromTo] || [];
      if (!result.promotions[fromTo].includes(promotion)) {
        result.promotions[fromTo].push(promotion);
      }
    }
  }

  return result;
}

const reBestMove =
  /^bestmove ([KQ]?)([a-j](?:10|[1-9]))([a-j](?:10|[1-9]))([a-z]?)(?=\s|$)/;

export function parseBestMove(data: string): BestMove | undefined {
  const matchMove = data.match(reBestMove);
  if (!matchMove) {
    return undefined;
  }
  const [, coronation, from, to, promotion] = matchMove;
  return {
    from: enginePositionToBoard(from),
    to: enginePositionToBoard(to),
    promotion: promotion as BestMove["promotion"],
    coronation: coronation as BestMove["coronation"],
  };
}

export function parseBestChoice(line: string): BestChoice | undefined {
  const match = /^bestchoice (accept|decline)(?: reply ([a-j](?:10|[1-9])[a-j](?:10|[1-9])[qnbr]?))?$/.exec(line);
  if (!match) return;
  return { choice: match[1] as BestChoice["choice"], reply: match[2] ? parseBestMove(`bestmove ${match[2]}`) : undefined };
}

const reScore = /\bscore (cp|mate) (-?\d+)\b/;

export function checkScore(line: string): Score | undefined {
  if (!line.startsWith("info depth ")) {
    return undefined;
  }
  const match = line.match(reScore);
  if (match) {
    const [, type, score] = match;
    if (type === "mate") {
      return { type: ScoreType.Mate, value: Number(score) };
    }
    if (type === "cp") {
      const raw = winningChances(Number(score));
      const value = Math.round(raw * 100);
      return { type: ScoreType.Chances, value };
    }
    throw new Error("unexpected type " + type);
  }
  return undefined;
}

// Формулы расчёта украдены из lichess.org
export function winningChances(cp: number): number {
  return 2 / (1 + Math.exp(-0.004 * cp)) - 1;
}
