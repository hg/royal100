import { useCallback, useEffect, useRef } from "react";
import { FaChessKnight } from "react-icons/fa";
import styles from "./index.module.css";
import { GameConfig } from "../../game/game";
import { MoveHistory } from "./MoveHistory";
import { GameSettings, useSettings } from "./GameSettings";
import { useGame } from "./hooks";
import { ControlPanel } from "./ControlPanel";
import { ZenButton } from "./ZenButton";
import { BoardModeButton } from "./BoardModeButton";
import { attachBoard } from "./board";
import { SerializedState } from "../../game/state";
import { ChessHelpButton } from "./ChessHelp/ChessHelpButton";
import { Dialog, DialogClose } from "../../components/Dialog";
import { useMessages } from "../../i18n";
import { notify } from "../../utils/notices";
import { transitionView } from "../../utils/viewTransition";
import { formatGameResult } from "./format";

interface Props {
  config: GameConfig;
  state?: SerializedState;
  onReturnToSetup: () => void;
}

export function ChessBoard({ config, state, onReturnToSetup }: Props) {
  const messages = useMessages();
  const { appName, board, history, save } = messages;
  const ref = useRef<HTMLDivElement | null>(null);
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useSettings();
  const { game, leaveGame, saveFailed } = useGame(config, state, onReturnToSetup);
  const showSidebar = settings.showSidebar || !game?.isPlaying;
  const result = game && formatGameResult(game.state, messages);
  const showSettings = useCallback(() => settingsDialog.current?.showModal(), []);
  const onBoardError = useCallback((error: unknown) => {
    console.error(error);
    notify(({ board }) => board.moveFailed, { kind: "error" });
  }, []);

  useEffect(() => {
    if (!game || !ref.current) return;
    return attachBoard(ref.current, game, onBoardError, settings.boardMode, settings.background);
  }, [game, settings.boardMode, settings.background, onBoardError]);

  const toggleBoardMode = useCallback(() => {
    setSettings((old) => ({ ...old, boardMode: old.boardMode === "3d" ? "2d" : "3d" }));
  }, [setSettings]);

  const toggleSidebar = useCallback(
    () => transitionView("zen", () => {
      setSettings((old) => ({ ...old, showSidebar: !old.showSidebar }));
    }),
    [setSettings]
  );

  return (
    <main className={`${styles.wrap} ${settings.boardMode === "3d" ? styles.stage3d : ""} app-screen board-wrap ${settings.pieces}`}>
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
          <BoardModeButton mode={settings.boardMode} onToggle={toggleBoardMode} />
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
          <div className={`${styles.board} ${settings.background} ${settings.boardMode === "3d" ? styles.board3d : ""}`}>
            <div ref={ref} className="cg-wrap" />
          </div>
        </section>

        {showSidebar && (
          <>
            <aside className={styles.control} aria-label={board.controls}>
              {game && (
                <ControlPanel game={game} onShowSettings={showSettings} onReturnToSetup={leaveGame} />
              )}
            </aside>
            <aside className={styles.history} aria-labelledby="history-title">
              <header>
                <h2 id="history-title">{history.title}</h2>
                <span title={history.count}>{game?.moves.length ?? 0}</span>
              </header>
              {game && (
                <MoveHistory
                  detailed={settings.history === "detailed"}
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

      <Dialog ref={settingsDialog} heading={board.settings}>
        <GameSettings value={settings} onSet={(next) => setSettings((previous) => ({ ...previous, ...next }))} />
        <DialogClose />
      </Dialog>
    </main>
  );
}
