import { Game } from "../../../game/game";
import { Statistic } from "antd";
import styles from "./index.module.css";
import React from "react";
import { formatScore } from "../format";

interface Props {
  game: Game;
}

export function GameScore({ game }: Props) {
  const score = game.gameScore;

  return score ? (
    <Statistic
      value={formatScore(score)}
      title="Перевес противника"
      className={styles.stat}
    />
  ) : null;
}
