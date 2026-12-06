import { useLayoutEffect, useReducer } from "react";
import styles from "./index.module.css";
import { Color } from "chessgroundx/types";
import { Clock } from "../../../game/clock";
import { formatTime } from "../../../utils/time";
import { useMessages } from "../../../i18n";

interface Props {
  color: Color;
  clock: Clock;
}

export function TimeClock({ color, clock }: Props) {
  const { board } = useMessages();
  const [, refresh] = useReducer((revision: number) => revision + 1, 0);
  useLayoutEffect(() => clock.subscribe(refresh), [clock]);

  const side = board.side[color];
  const remaining = clock.remainingMs;
  return (
    <div className={`${styles.clock} ${clock.isActive ? styles.active : ""}`}>
      <div className={styles.side}>
        <span className={`${styles.dot} ${styles[color]}`} aria-hidden="true" />
        {side}
      </div>
      <time className={styles.time} dateTime={`PT${Math.round(remaining / 1000)}S`}>
        {formatTime(remaining)}
      </time>
      <progress max={100} value={clock.remainingPct} aria-label={board.timeRemaining(side)} />
    </div>
  );
}
