import type { File, Key, Rank } from "chessgroundx/types";

export interface SquareInput {
  file?: File;
  rank?: Rank;
}

const files = "abcdefghij";
const ranks = "123456789:";
const keymap = new Map<string, SquareInput>();
for (const file of files) {
  keymap.set(`Key${file.toUpperCase()}`, { file: file as File });
}
for (const rank of ranks) {
  keymap.set(`Digit${rank === ":" ? "0" : rank}`, { rank: rank as Rank });
}
export const squareKeys = [...keymap.keys()];

export function addSquareKey(input: SquareInput, code: string): SquareInput {
  const key = keymap.get(code);
  const file = input.file ?? key?.file;
  const rank = input.rank ?? key?.rank;
  return file === input.file && rank === input.rank ? input : { file, rank };
}

export function inputSquare({ file, rank }: SquareInput): Key | undefined {
  return file && rank ? `${file}${rank}` : undefined;
}
