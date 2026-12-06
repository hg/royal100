import { Game } from "../../../game/game";
import styles from "./index.module.css";
import { formatScore } from "../format";

interface Props {
  game: Game;
}

export function GameScore({ game }: Props) {
  const score = game.gameScore;

  return score ? (
    <dl className={styles.stat}>
      <dt>Перевес противника</dt>
      <dd>{formatScore(score)}</dd>
    </dl>
  ) : null;
}
