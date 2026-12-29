import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { FaChessKing, FaChessKnight, FaChessQueen } from "react-icons/fa";
import { calibrateMoveTime } from "../../game/calibration";
import type { ComputerLevel } from "../../game/calibration";
import { GameConfig, OpponentType } from "../../game/game";
import type { SerializedState } from "../../game/state";
import { moveTimeRange } from "../../game/types";
import type { StateSetter } from "../../types";
import { LanguageSelector } from "../../components/LanguageSelector";
import { useMessages } from "../../i18n";
import { randomColor, validateFen } from "../../utils/chess";
import { generate960 } from "../../utils/variants";
import { AdvancedSettings } from "./AdvancedSettings";
import { SavedGames } from "./SavedGames";
import { Settings } from "./Settings";
import type { Calibration, SideChoice } from "./Settings";
import styles from "./index.module.css";

interface Props {
  config: GameConfig;
  setConfig: StateSetter<GameConfig>;
  onStartGame: (config: GameConfig) => void;
  onLoadGame: (state: SerializedState) => void;
}

function NewGame({ config, setConfig, onStartGame }: Omit<Props, "onLoadGame">) {
  const { setup } = useMessages();
  const [side, setSide] = useState<SideChoice>(config.myColor);
  const [calibration, setCalibration] = useState<Calibration>();
  const activeCalibration = useRef<AbortController | null>(null);
  const invalidFen = Boolean(config.fen && !validateFen(config.fen));
  const cannotStart = invalidFen || calibration?.status === "running";

  useEffect(() => () => activeCalibration.current?.abort(), []);

  function cancelCalibration() {
    activeCalibration.current?.abort();
    setCalibration(undefined);
  }

  function changeOpponent(opponent: OpponentType) {
    cancelCalibration();
    setConfig(current => ({ ...current, opponent }));
  }

  function changeMoveTime(plyTime: number | undefined) {
    cancelCalibration();
    setConfig(current => ({ ...current, plyTime }));
  }

  async function calibrate(level: ComputerLevel) {
    activeCalibration.current?.abort();
    const run = new AbortController();
    activeCalibration.current = run;
    setCalibration({ status: "running", level });
    try {
      const plyTime = await calibrateMoveTime(level, run.signal);
      if (run.signal.aborted) return;
      setConfig(current => ({ ...current, plyTime }));
      setCalibration({ status: "applied", level });
    } catch (error) {
      if (run.signal.aborted) return;
      console.error(error);
      setCalibration({ status: "failed" });
    } finally {
      if (activeCalibration.current === run) activeCalibration.current = null;
    }
  }

  function startGame(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (cannotStart) return;

    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const variant960 = submitter instanceof HTMLButtonElement && submitter.value === "960";
    const myColor = config.opponent === OpponentType.Computer ? side : "white";
    onStartGame({
      ...config,
      plyTime: config.plyTime ?? moveTimeRange.default,
      fen: variant960 ? generate960() : config.fen,
      myColor: myColor === "random" ? randomColor() : myColor,
    });
  }

  return (
    <form className={styles.setup} onSubmit={startGame}>
      <Settings
        config={config} setConfig={setConfig} side={side} setSide={setSide}
        calibration={calibration} onCalibrate={calibrate}
        onOpponentChange={changeOpponent} onMoveTimeChange={changeMoveTime}
      />

      <details className="disclosure">
        <summary>{setup.advanced}</summary>
        <AdvancedSettings
          config={config} setConfig={setConfig} invalidFen={invalidFen} onMoveTimeChange={changeMoveTime}
        />
      </details>

      <div className={styles.startActions}>
        <button className="primary" disabled={cannotStart}>
          <FaChessKing aria-hidden="true" /> {setup.startGame}
        </button>
        <button value="960" disabled={cannotStart}>
          <FaChessQueen aria-hidden="true" /> {setup.start960}
        </button>
      </div>
    </form>
  );
}

export function StartNewGame({ config, setConfig, onStartGame, onLoadGame }: Props) {
  const { appName, home, online } = useMessages();

  return (
    <main className={`${styles.wrap} app-screen`}>
      <header className={styles.masthead}>
        <FaChessKnight aria-hidden="true" />
        <h1>{appName}</h1>
        <LanguageSelector />
      </header>
      <nav className={styles.online}>
        <a href="/">← {home.title}</a>
        <a href="/online">{online.title} →</a>
      </nav>

      <section className={styles.sheet} aria-labelledby="setup-title">
        <header className={styles.sheetHeader}>
          <h2 id="setup-title">{online.offline}</h2>
        </header>
        <NewGame config={config} setConfig={setConfig} onStartGame={onStartGame} />
      </section>
      <SavedGames onLoadGame={onLoadGame} />
    </main>
  );
}
