import type { Color, Letter } from "chessgroundx/types";
import { confirmDialog, showDialog } from "../../utils/dialogs";
import { sound, Track } from "./audio";

const pieces = [
  ["q", "Ферзь"],
  ["r", "Ладья"],
  ["b", "Слон"],
  ["n", "Конь"],
] as const;

export function confirmPrincessPromotion(signal: AbortSignal): Promise<boolean> {
  sound.play(Track.Confirm);
  return confirmDialog(
    "Превращение принцессы в королеву",
    <p>Ваша королева была взята. Желаете превратить принцессу в королеву?</p>,
    signal
  );
}

export async function choosePromotion(
  side: Color,
  promotions: string[],
  signal: AbortSignal
): Promise<Letter> {
  sound.play(Track.Confirm);
  const actions = pieces
    .filter(([piece]) => promotions.includes(piece))
    .map(([piece, label]) => ({
      value: piece,
      label: <><span className={`piece-preview ${piece}-piece ${side}`} aria-hidden="true" />{label}</>,
    }));
  if (!actions.length) {
    throw new Error("No supported pawn promotions");
  }
  const promotion = await showDialog({
    title: "Выберите фигуру",
    actions,
    actionClass: "board-wrap royal promotion-choices",
    cancelable: false,
    signal,
  });
  if (!promotion) {
    throw new Error("Promotion dialog closed without a choice");
  }
  return promotion;
}
