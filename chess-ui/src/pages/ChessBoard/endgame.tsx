import { StateType } from "../../game/game";
import type { Game } from "../../game/game";
import { getMessages } from "../../i18n";
import { pieces } from "../../utils/consts";
import { showDialog } from "../../utils/dialogs";
import { sound, Track } from "./audio";
import { formatGameResult } from "./format";
import styles from "./index.module.css";

export function onGameStateChanged(game: Game, signal: AbortSignal) {
  const messages = getMessages();
  const state = game.state;
  const { message, reason } = formatGameResult(state, messages);

  if (state.state === StateType.Win && !game.isAuto) {
    sound.play(game.hasWon ? Track.Win : Track.Lose);
  }
  if (message) {
    const summary = <p>{message}: {reason}</p>;
    void showDialog({
      title: messages.result.gameOver,
      content: state.state === StateType.Win ? (
        <div className={`${styles.winSummary} board-wrap merida`}>
          <span className={`piece-preview ${pieces.king} ${state.side}`} aria-hidden="true" />
          {summary}
        </div>
      ) : summary,
      actions: [{ value: "close", label: messages.close, primary: true }],
      signal,
    }).catch((error) => {
      if (!signal.aborted) console.error(error);
    });
  }
}
