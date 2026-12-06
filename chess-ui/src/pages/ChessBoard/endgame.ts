import { StateType } from "../../game/game";
import type { Game } from "../../game/game";
import { sound, Track } from "./audio";
import { Modal } from "antd";
import { formatGameResult } from "./format";

export function onGameStateChanged(game: Game) {
  const { message, reason } = formatGameResult(game.state);

  if (game.state.state === StateType.Win) {
    sound.play(game.hasWon ? Track.Win : Track.Lose);
  }
  if (message) {
    Modal.info({
      title: "Партия завершена",
      content: `${message}: ${reason}`,
    });
  }
}
