import { Game } from "../../../game/game";
import { TimeClock } from "../TimeClock";
import styles from "./index.module.css";
import { GameScore } from "./GameScore";
import { GameButtons } from "./GameButtons";

interface Props {
  game: Game;
  onShowSettings: () => void;
  onReturnToSetup: () => void;
}

export const ControlPanel = ({ game, onShowSettings, onReturnToSetup }: Props) => (
  <div className={styles.panel}>
    {game.clocks.used && (
      <div className={styles.topClock}>
        <TimeClock color={game.topColor} clock={game.clocks[game.topColor]} />
      </div>
    )}

    <div className={styles.buttons}>
      <GameScore game={game} />
      <GameButtons game={game} onShowSettings={onShowSettings} onReturnToSetup={onReturnToSetup} />
    </div>

    {game.clocks.used && (
      <div className={styles.bottomClock}>
        <TimeClock
          color={game.bottomColor}
          clock={game.clocks[game.bottomColor]}
        />
      </div>
    )}
  </div>
);
