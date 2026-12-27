import { useCallback, useRef, useState } from "react";
import { FaChessKnight } from "react-icons/fa";
import { FiList, FiTable, FiX } from "react-icons/fi";
import styles from "./index.module.css";
import { GameConfig } from "../../game/game";
import { MoveHistory } from "./MoveHistory";
import { GameSettings, useSettings } from "./GameSettings";
import { useGame } from "./hooks";
import { ControlPanel } from "./ControlPanel";
import { SoundButton } from "./SoundButton";
import { ZenButton } from "./ZenButton";
import { SerializedState } from "../../game/state";
import { ChessHelpButton } from "./ChessHelp/ChessHelpButton";
import { useMessages } from "../../i18n";
import { hotkeys, useHotkey } from "../../utils/hotkeys";
import { transitionView } from "../../utils/viewTransition";
import { formatGameResult } from "./format";

interface Props {
  config: GameConfig;
  state?: SerializedState;
  onReturnToSetup: () => void;
}

export function ChessBoard({ config, state, onReturnToSetup }: Props) {
  const messages = useMessages();
  const { appName, board, history, save, settings: labels } = messages;
  const ref = useRef<HTMLDivElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useSettings();
  const { game, leaveGame, saveFailed } = useGame(ref, config, state, onReturnToSetup);
  const showSidebar = settings.showSidebar || !game?.isPlaying;
  const detailedHistory = settings.history === "detailed";
  const result = game && formatGameResult(game.state, messages);
  const showSettings = useCallback(() => setSettingsOpen(true), []);
  const hideSettings = useCallback(() => setSettingsOpen(false), []);

  useHotkey(
    hotkeys.settings,
    useCallback(() => {
      if (settingsOpen) setSettingsOpen(false);
    }, [settingsOpen]),
  );

  const toggleSidebar = useCallback(
    () => transitionView("zen", () => {
      setSettings((old) => ({ ...old, showSidebar: !old.showSidebar }));
    }),
    [setSettings]
  );

  const toggleSound = useCallback(() => {
    setSettings((old) => ({ ...old, sound: !old.sound }));
  }, [setSettings]);

  const toggleHistory = useCallback(() => {
    setSettings((old) => ({
      ...old,
      history: old.history === "detailed" ? "compact" : "detailed",
    }));
  }, [setSettings]);

  return (
    <main className={`${styles.wrap} app-screen board-wrap ${settings.pieces}`}>
      <header className={styles.topbar}>
        <div className={styles.brand}>
          <FaChessKnight aria-hidden="true" />
          <h1>{appName}</h1>
        </div>
        <div className={styles.gameStatus} role="status">
          {!game?.isReady ? (
            <span>{board.preparing}</span>
          ) : game.isPlaying ? (
            <span>{board.turn[game.turnColor]}</span>
          ) : (
            <span>{result?.message || board.paused}</span>
          )}
        </div>
        <div className={styles.tools}>
          <SoundButton enabled={settings.sound} onToggle={toggleSound} />
          <ZenButton shown={showSidebar} disabled={!game?.isPlaying} onToggle={toggleSidebar} />
          <ChessHelpButton />
        </div>
      </header>

      {saveFailed && <p className="notice error" role="alert">{save.writeFailed}</p>}
      {game?.phase === "engineUnavailable" && <section className="notice error" role="alert">
        {board.unavailable}{" "}
        <button onClick={game.retryEngine}>{board.retry}</button>{" "}
        <button onClick={leaveGame}>{board.leaveGame}</button>
      </section>}

      <div className={`${styles.layout} ${showSidebar ? "" : styles.zen}`}>
        <section className={styles.boardWrap} aria-label={board.label}>
          <div className={`${styles.board} ${settings.background}`}>
            <div ref={ref} className="cg-wrap" />
          </div>
        </section>

        {showSidebar && (
          <>
            <aside className={styles.control} aria-label={settingsOpen ? board.settings : board.controls}>
              {game && (settingsOpen ? (
                <section className={styles.settingsPanel} aria-labelledby="settings-title">
                  <header>
                    <h2 id="settings-title">{board.settings}</h2>
                    <button
                      type="button"
                      className="icon-button"
                      title={`${messages.close} (${hotkeys.settings})`}
                      aria-label={messages.close}
                      onClick={hideSettings}
                    >
                      <FiX aria-hidden="true" />
                    </button>
                  </header>
                  <GameSettings
                    value={settings}
                    onSet={(next) => setSettings((previous) => ({ ...previous, ...next }))}
                  />
                </section>
              ) : (
                <ControlPanel game={game} onShowSettings={showSettings} onReturnToSetup={leaveGame} />
              ))}
            </aside>
            <aside className={styles.history} aria-labelledby="history-title">
              <header>
                <h2 id="history-title">{history.title}</h2>
                <div className={styles.historyTools}>
                  <button
                    type="button"
                    className="icon-button"
                    title={detailedHistory ? labels.compact : labels.detailed}
                    aria-label={detailedHistory ? labels.compact : labels.detailed}
                    onClick={toggleHistory}
                  >
                    {detailedHistory ? <FiList aria-hidden="true" /> : <FiTable aria-hidden="true" />}
                  </button>
                  <span title={history.count}>{game?.moves.length ?? 0}</span>
                </div>
              </header>
              {game && (
                <MoveHistory
                  detailed={detailedHistory}
                  moves={game.moves}
                  canMove={game.canUndo}
                  setMove={game.undoMove}
                  current={game.currentMove}
                />
              )}
            </aside>
          </>
        )}
      </div>
    </main>
  );
}
