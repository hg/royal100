import { StateType } from "../../game/game";
import type { Game } from "../../game/game";
import { sound, Track } from "./audio";
import { showDialog } from "../../utils/dialogs";
import { formatGameResult } from "./format";

export function onGameStateChanged(game: Game, signal: AbortSignal) {
  const { message, reason } = formatGameResult(game.state);

  if (game.state.state === StateType.Win) {
    sound.play(game.hasWon ? Track.Win : Track.Lose);
  }
  if (message) {
    void showDialog({
      title: "Партия завершена",
      content: <p>{message}: {reason}</p>,
      actions: [{ value: "close", label: "Закрыть", primary: true }],
      signal,
    }).catch((error) => {
      if (!signal.aborted) console.error(error);
    });
  }
}
