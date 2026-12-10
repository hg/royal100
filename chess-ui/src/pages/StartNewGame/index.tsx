import { useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { FaChessKing, FaChessKnight, FaChessQueen } from "react-icons/fa";
import { FiFileText, FiFolder, FiPlus } from "react-icons/fi";
import { GameConfig, GameState, OpponentType, StateType } from "../../game/game";
import { parseState, recoverCoronationTimeout, SerializedClocks, SerializedState } from "../../game/state";
import type { StateSetter } from "../../types";
import { LanguageSelector } from "../../components/LanguageSelector";
import { useMessages } from "../../i18n";
import type { Messages } from "../../i18n/en";
import { randomColor, validateFen } from "../../utils/chess";
import { notify } from "../../utils/notices";
import { formatTime } from "../../utils/time";
import { generate960 } from "../../utils/variants";
import { formatGameResult } from "../ChessBoard/format";
import { AdvancedSettings } from "./AdvancedSettings";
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

function stateToString(state: GameState, messages: Messages) {
  if (state.state === StateType.Playing) {
    return messages.save.unfinished;
  }
  const { message, reason } = formatGameResult(state, messages);
  return message ? `${message}: ${reason}` : messages.board.paused;
}

function formatSideTime(clock: SerializedClocks[keyof SerializedClocks]) {
  return `${formatTime(clock.remaining)} / ${formatTime(clock.total)}`;
}

function ContinueGame({ onLoadGame }: Pick<Props, "onLoadGame">) {
  const messages = useMessages();
  const { save, setup, history } = messages;
  const fileRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<SerializedState>();
  const [fileName, setFileName] = useState<string>();

  async function onLoadSave(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    setState(undefined);
    setFileName(undefined);
    if (!file) return;
    if (!file.name.endsWith(".royal100")) {
      input.value = "";
      notify(({ save }) => save.invalidFileType, { kind: "error" });
      return;
    }

    setFileName(file.name);
    let saved: SerializedState | undefined;
    try {
      saved = parseState(await file.text());
    } catch {
      // Read errors are handled like invalid saves below.
    }
    if (fileRef.current !== input || input.files?.[0] !== file) return;

    if (!saved) {
      input.value = "";
      setFileName(undefined);
      notify(({ save }) => save.loadFailed, { kind: "error" });
      return;
    }

    const recovered = recoverCoronationTimeout(saved);
    setState(recovered ?? saved);
    if (recovered) {
      notify(({ save }) => save.recovered, {
        description: ({ save }) => save.recoveredDetails,
      });
    }
  }

  function loadGame() {
    if (state) {
      onLoadGame(state);
    }
  }

  return (
    <div className={styles.loadGame}>
      <div className="field">
        <label htmlFor="saved-game" id="saved-game-label">{save.savedGame}</label>
        <label htmlFor="saved-game" className={styles.filePicker}>
          <input
            id="saved-game"
            ref={fileRef}
            type="file"
            accept=".royal100"
            aria-labelledby="saved-game-label"
            aria-describedby="saved-game-name saved-game-hint"
            onChange={onLoadSave}
          />
          <FiFileText aria-hidden="true" />
          <span id="saved-game-name" className={styles.fileName}>{fileName ?? save.noFile}</span>
          <span className={styles.fileButton} aria-hidden="true">{save.chooseFile}</span>
        </label>
        <small id="saved-game-hint" className="muted">{save.fileHint}</small>
      </div>

      {state && (
        <dl className={styles.saveSummary}>
          <div><dt>{save.result}</dt><dd>{stateToString(state.state, messages)}</dd></div>
          <div><dt>{history.count}</dt><dd>{state.moves.length}</dd></div>
          <div><dt>{save.whiteTime}</dt><dd>{formatSideTime(state.clocks.white)}</dd></div>
          <div><dt>{save.blackTime}</dt><dd>{formatSideTime(state.clocks.black)}</dd></div>
        </dl>
      )}

      <div className="actions">
        <button type="button" className="primary" disabled={!state} onClick={loadGame}>
          <FaChessKing aria-hidden="true" /> {setup.continueGame}
        </button>
      </div>
    </div>
  );
}

export function StartNewGame({ config, setConfig, onStartGame, onLoadGame }: Props) {
  const { appName, setup } = useMessages();
  const [loadingSave, setLoadingSave] = useState(false);

  return (
    <main className={`${styles.wrap} app-screen`}>
      <header className={styles.masthead}>
        <FaChessKnight aria-hidden="true" />
        <h1>{appName}</h1>
      </header>

      <section className={styles.sheet} aria-labelledby="setup-title">
        <header className={styles.sheetHeader}>
          <h2 id="setup-title">{setup.heading}</h2>
          <LanguageSelector />
        </header>
        <div className={styles.modes} role="group" aria-label={setup.heading}>
          <button type="button" aria-pressed={!loadingSave} aria-controls="setup-game" onClick={() => setLoadingSave(false)}>
            <FiPlus aria-hidden="true" /> {setup.newGame}
          </button>
          <button type="button" aria-pressed={loadingSave} aria-controls="load-game" onClick={() => setLoadingSave(true)}>
            <FiFolder aria-hidden="true" /> {setup.continueGame}
          </button>
        </div>

        <div id="setup-game" className={styles.modePanel} hidden={loadingSave}>
          <NewGame config={config} setConfig={setConfig} onStartGame={onStartGame} />
        </div>
        <div id="load-game" className={styles.modePanel} hidden={!loadingSave}>
          <ContinueGame onLoadGame={onLoadGame} />
        </div>
      </section>
    </main>
  );
}
