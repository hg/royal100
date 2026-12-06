import { useLayoutEffect, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { FaChessKing, FaChessQueen } from "react-icons/fa";
import { FiFolder, FiPlus } from "react-icons/fi";
import { GameConfig, GameState, OpponentType, StateType } from "../../game/game";
import { parseState, recoverCoronationTimeout, SerializedClocks, SerializedState } from "../../game/state";
import type { StateSetter } from "../../types";
import { appName } from "../../utils/consts";
import { randomColor, validateFen } from "../../utils/chess";
import { notify } from "../../utils/notices";
import { formatTime } from "../../utils/time";
import { generate960 } from "../../utils/variants";
import { formatGameResult } from "../ChessBoard/format";
import { navigateTo, routes } from "../routes";
import { AdvancedSettings } from "./AdvancedSettings";
import { Settings, SideChoice } from "./Settings";
import icon from "../../assets/icon.svg";
import styles from "./index.module.css";

interface Props {
  config: GameConfig;
  setConfig: StateSetter<GameConfig>;
  onLoadState: (state?: SerializedState) => void;
}

function NewGame({ config, setConfig }: Pick<Props, "config" | "setConfig">) {
  const [side, setSide] = useState<SideChoice>(config.myColor);
  const invalidFen = Boolean(config.fen && !validateFen(config.fen));

  useLayoutEffect(() => {
    setConfig((previous) => ({ ...previous, fen: undefined }));
  }, [setConfig]);

  function startGame(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invalidFen) return;

    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const variant960 = submitter instanceof HTMLButtonElement && submitter.value === "960";
    const myColor = config.opponent === OpponentType.Human ? "white" : side;
    const nextConfig = {
      ...config,
      fen: variant960 ? generate960() : config.fen,
      myColor: myColor === "random" ? randomColor() : myColor,
    };
    navigateTo(routes.chess, { prepare: () => setConfig(nextConfig) });
  }

  return (
    <form className={styles.setup} onSubmit={startGame}>
      <Settings config={config} setConfig={setConfig} side={side} setSide={setSide} />

      <details className="disclosure">
        <summary>Дополнительные настройки</summary>
        <AdvancedSettings config={config} setConfig={setConfig} invalidFen={invalidFen} />
      </details>

      <div className="actions">
        <button className="primary" disabled={invalidFen}>
          <FaChessKing aria-hidden="true" /> Начать игру
        </button>
        <button value="960" disabled={invalidFen}>
          <FaChessQueen aria-hidden="true" /> Начать игру (960)
        </button>
      </div>
    </form>
  );
}

function stateToString(state: GameState) {
  if (state.state === StateType.Playing) {
    return "Игра не завершена";
  }
  const { message, reason } = formatGameResult(state);
  return message ? `${message}: ${reason}` : "Игра приостановлена";
}

function formatSideTime(clock: SerializedClocks[keyof SerializedClocks]) {
  return `${formatTime(clock.remaining)} / ${formatTime(clock.total)}`;
}

function ContinueGame({ onLoadState }: Pick<Props, "onLoadState">) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<SerializedState>();

  async function onLoadSave(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    setState(undefined);
    if (!file) return;
    if (!file.name.endsWith(".royal100")) {
      input.value = "";
      notify("Выберите файл с сохранением игры.", { kind: "error" });
      return;
    }

    let saved: SerializedState | undefined;
    try {
      saved = parseState(await file.text());
    } catch {
      // Read errors are handled like invalid saves below.
    }
    if (fileRef.current !== input || input.files?.[0] !== file) return;

    if (!saved) {
      input.value = "";
      notify("Не удалось загрузить сохранённую игру.", { kind: "error" });
      return;
    }

    const recovered = recoverCoronationTimeout(saved);
    setState(recovered ?? saved);
    if (recovered) {
      notify("Партия восстановлена до ошибочного хода", {
        description: "Время компьютера восстановлено по оставшемуся времени игрока.",
      });
    }
  }

  function loadGame() {
    if (state) {
      navigateTo(routes.chess, { prepare: () => onLoadState(state) });
    }
  }

  return (
    <div className={styles.loadGame}>
      <div className="field">
        <label htmlFor="saved-game">Сохранённая игра</label>
        <input id="saved-game" ref={fileRef} type="file" accept=".royal100" onChange={onLoadSave} />
        <small className="muted">Выберите файл .royal100</small>
      </div>

      {state && (
        <dl className={styles.saveSummary}>
          <div><dt>Результат</dt><dd>{stateToString(state.state)}</dd></div>
          <div><dt>Всего полуходов</dt><dd>{state.moves.length}</dd></div>
          <div><dt>Время белых</dt><dd>{formatSideTime(state.clocks.white)}</dd></div>
          <div><dt>Время чёрных</dt><dd>{formatSideTime(state.clocks.black)}</dd></div>
        </dl>
      )}

      <div className="actions">
        <button type="button" className="primary" disabled={!state} onClick={loadGame}>
          <FaChessKing aria-hidden="true" /> Продолжить игру
        </button>
      </div>
    </div>
  );
}

export function StartNewGame({ config, setConfig, onLoadState }: Props) {
  const [loadingSave, setLoadingSave] = useState(false);

  useLayoutEffect(() => {
    onLoadState(undefined);
  }, [onLoadState]);

  return (
    <main className={`${styles.wrap} app-screen`}>
      <header className={styles.header}>
        <img src={icon} width={64} height={64} alt="" />
        <div>
          <p className="eyebrow">Шахматы на доске 10 × 10</p>
          <h1>{appName}</h1>
        </div>
      </header>

      <div className={styles.form}>
        <div className={styles.modes} role="group" aria-label="Подготовка партии">
          <button type="button" aria-pressed={!loadingSave} aria-controls="setup-game" onClick={() => setLoadingSave(false)}>
            <FiPlus aria-hidden="true" /> Новая игра
          </button>
          <button type="button" aria-pressed={loadingSave} aria-controls="load-game" onClick={() => setLoadingSave(true)}>
            <FiFolder aria-hidden="true" /> Продолжить игру
          </button>
        </div>

        <div id="setup-game" className={styles.modePanel} hidden={loadingSave}>
          <NewGame config={config} setConfig={setConfig} />
        </div>
        <div id="load-game" className={styles.modePanel} hidden={!loadingSave}>
          <ContinueGame onLoadState={onLoadState} />
        </div>
      </div>
    </main>
  );
}
