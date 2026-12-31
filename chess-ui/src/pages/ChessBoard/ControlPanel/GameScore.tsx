import type { CSSProperties } from "react";
import type { Game } from "../../../game/game";
import styles from "./index.module.css";
import { formatEvaluation } from "../format";
import { useMessages } from "../../../i18n";

interface Props {
  game: Game;
}

export function GameScore({ game }: Props) {
  const messages = useMessages();
  const { board } = messages;
  const score = game.gameScore;
  if (!score) return null;

  const { balance, label } = formatEvaluation(score, messages);
  return (
    <div
      className={styles.balance}
      role="meter"
      aria-label={board.evaluation}
      aria-valuemin={-100}
      aria-valuemax={100}
      aria-valuenow={balance}
      aria-valuetext={label}
      title={label}
    >
      <span>{board.side.white}</span>
      <span className={styles.balanceTrack} style={{ "--balance-position": `${50 + balance / 2}%` } as CSSProperties}>
        <span className={styles.balanceFill} />
      </span>
      <span>{board.side.black}</span>
    </div>
  );
}
