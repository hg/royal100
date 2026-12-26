import { useState } from "react";
import type { FormEvent } from "react";
import { FaChessKing, FaChessKnight, FaChessQueen } from "react-icons/fa";
import { GameConfig, OpponentType } from "../../game/game";
import type { SerializedState } from "../../game/state";
import type { StateSetter } from "../../types";
import { LanguageSelector } from "../../components/LanguageSelector";
import { useMessages } from "../../i18n";
import { randomColor, validateFen } from "../../utils/chess";
import { generate960 } from "../../utils/variants";
import { AdvancedSettings } from "./AdvancedSettings";
import { SavedGames } from "./SavedGames";
import { Settings, SideChoice } from "./Settings";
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
  const invalidFen = Boolean(config.fen && !validateFen(config.fen));

  function startGame(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invalidFen) return;

    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const variant960 = submitter instanceof HTMLButtonElement && submitter.value === "960";
    const myColor = config.opponent === OpponentType.Computer ? side : "white";
    onStartGame({
      ...config,
      fen: variant960 ? generate960() : config.fen,
      myColor: myColor === "random" ? randomColor() : myColor,
    });
  }

  return (
    <form className={styles.setup} onSubmit={startGame}>
      <Settings config={config} setConfig={setConfig} side={side} setSide={setSide} />

      <details className="disclosure">
        <summary>{setup.advanced}</summary>
        <AdvancedSettings config={config} setConfig={setConfig} invalidFen={invalidFen} />
      </details>

      <div className={styles.startActions}>
        <button className="primary" disabled={invalidFen}>
          <FaChessKing aria-hidden="true" /> {setup.startGame}
        </button>
        <button value="960" disabled={invalidFen}>
          <FaChessQueen aria-hidden="true" /> {setup.start960}
        </button>
      </div>
    </form>
  );
}

export function StartNewGame({ config, setConfig, onStartGame, onLoadGame }: Props) {
  const { appName, home, online } = useMessages();
  const desktop=location.host==="localhost:16810";

  return (
    <main className={`${styles.wrap} app-screen`}>
      <header className={styles.masthead}>
        <FaChessKnight aria-hidden="true" />
        <h1>{appName}</h1>
      </header>
      <nav className={styles.online}>
        {!desktop && <a href="/">← {home.title}</a>}
        <a href={desktop?"https://royalchess100.com/online":"/online"}
          target={desktop?"_blank":undefined} rel="noopener">{online.title} →</a>
      </nav>

      <section className={styles.sheet} aria-labelledby="setup-title">
        <header className={styles.sheetHeader}>
          <h2 id="setup-title">{online.offline}</h2>
          <LanguageSelector />
        </header>
        <NewGame config={config} setConfig={setConfig} onStartGame={onStartGame} />
      </section>
      <SavedGames onLoadGame={onLoadGame} />
    </main>
  );
}
