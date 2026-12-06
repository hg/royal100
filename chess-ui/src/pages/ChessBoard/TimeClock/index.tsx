import React, { Fragment, useLayoutEffect, useReducer } from "react";
import styles from "./index.module.css";
import { Color } from "chessgroundx/types";
import { Clock } from "../../../game/clock";
import { Progress } from "antd";
import { ProgressGradient } from "antd/lib/progress/progress";
import { formatTime } from "../../../utils/time";

interface Props {
  color: Color;
  clock: Clock;
}

const progressGradient: ProgressGradient = {
  from: "#e99910",
  to: "#8fea62",
};

export function TimeClock({ color, clock }: Props) {
  const [, refresh] = useReducer((revision: number) => revision + 1, 0);
  useLayoutEffect(() => clock.subscribe(refresh), [clock]);

  return (
    <Fragment>
      <div
        className={`${styles.clock} ${
          color === "white" ? styles.white : styles.black
        }`}
      >
        {formatTime(clock.remainingMs)}
      </div>

      <Progress
        type="line"
        percent={clock.remainingPct}
        showInfo={false}
        size="small"
        strokeColor={progressGradient}
      />
    </Fragment>
  );
}
