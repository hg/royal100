import { Game } from "../../../game/game";
import styles from "./index.module.css";
import { formatScore } from "../format";
import { useMessages } from "../../../i18n";

interface Props {
  game: Game;
}

export function GameScore({ game }: Props) {
  const messages = useMessages();
  const score = game.gameScore;

  return score ? (
    <dl className={styles.stat}>
      <dt>{messages.board.advantage}</dt>
      <dd>{formatScore(score, messages)}</dd>
    </dl>
  ) : null;
}
