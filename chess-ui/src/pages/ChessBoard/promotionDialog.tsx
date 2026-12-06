import type { Color, Letter } from "chessgroundx/types";
import { confirmDialog, showDialog } from "../../utils/dialogs";
import { sound, Track } from "./audio";
import { getMessages } from "../../i18n";

const pieces = ["q", "r", "b", "n"] as const;

export function confirmPrincessPromotion(signal: AbortSignal): Promise<boolean> {
  const { board } = getMessages();
  sound.play(Track.Confirm);
  return confirmDialog(
    board.coronation,
    <p>{board.coronationPrompt}</p>,
    signal
  );
}

export async function choosePromotion(
  side: Color,
  promotions: string[],
  signal: AbortSignal
): Promise<Letter> {
  const { board } = getMessages();
  sound.play(Track.Confirm);
  const actions = pieces
    .filter((piece) => promotions.includes(piece))
    .map((piece) => ({
      value: piece,
      label: <><span className={`piece-preview ${piece}-piece ${side}`} aria-hidden="true" />{board.promotion[piece]}</>,
    }));
  if (!actions.length) {
    throw new Error("No supported pawn promotions");
  }
  const promotion = await showDialog({
    title: board.choosePromotion,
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
