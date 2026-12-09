import { StateType } from "../../game/game";
import type { Game } from "../../game/game";
import { sound, Track } from "./audio";
import { showDialog } from "../../utils/dialogs";
import { formatGameResult } from "./format";
import { getMessages } from "../../i18n";

export function onGameStateChanged(game: Game, signal: AbortSignal) {
  const messages = getMessages();
  const { message, reason } = formatGameResult(game.state, messages);

  if (game.state.state === StateType.Win && !game.isAuto) {
    sound.play(game.hasWon ? Track.Win : Track.Lose);
  }
  if (message) {
    void showDialog({
      title: messages.result.gameOver,
      content: <p>{message}: {reason}</p>,
      actions: [{ value: "close", label: messages.close, primary: true }],
      signal,
    }).catch((error) => {
      if (!signal.aborted) console.error(error);
    });
  }
}
