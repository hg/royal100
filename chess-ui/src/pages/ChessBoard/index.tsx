import { useCallback, useRef } from "react";
import styles from "./index.module.css";
import { GameConfig } from "../../game/game";
import { MoveHistory } from "./MoveHistory";
import { GameSettings, useSettings } from "./GameSettings";
import { useGame } from "./hooks";
import { ControlPanel } from "./ControlPanel";
import { ZenButton } from "./ZenButton";
import { SerializedState } from "../../game/state";
import { ChessHelpButton } from "./ChessHelp/ChessHelpButton";
import { Dialog, DialogClose } from "../../components/Dialog";
import { appName } from "../../utils/consts";
import { transitionView } from "../../utils/viewTransition";
import { formatGameResult } from "./format";
import icon from "../../assets/icon.svg";

interface Props {
  config: GameConfig;
  state?: SerializedState;
  onReturnToSetup: () => void;
}

export function ChessBoard({ config, state, onReturnToSetup }: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useSettings();
  const game = useGame(ref, config, state, onReturnToSetup);
  const showSidebar = settings.showSidebar || !game?.isPlaying;
  const result = game && formatGameResult(game.state);
  const showSettings = useCallback(() => settingsDialog.current?.showModal(), []);

  const toggleSidebar = useCallback(
    () => transitionView("zen", () => {
      setSettings((old) => ({ ...old, showSidebar: !old.showSidebar }));
    }),
    [setSettings]
  );

  return (
    <main className={`${styles.wrap} app-screen board-wrap ${settings.pieces}`}>
      <header className={styles.topbar}>
        <div className={styles.brand}>
          <img src={icon} width={36} height={36} alt="" />
          <h1>{appName}</h1>
        </div>
        <div className={styles.gameStatus} role="status">
          {!game?.isReady ? (
            <span>Подготовка партии…</span>
          ) : game.isPlaying ? (
            <span>Ход {game.turnColor === "white" ? "белых" : "чёрных"}</span>
          ) : (
            <span>{result?.message || "Партия приостановлена"}</span>
          )}
        </div>
        <div className={styles.tools}>
          <ZenButton shown={showSidebar} disabled={!game?.isPlaying} onToggle={toggleSidebar} />
          <ChessHelpButton />
        </div>
      </header>

      <div className={`${styles.layout} ${showSidebar ? "" : styles.zen}`}>
        <section className={styles.boardWrap} aria-label="Шахматная доска">
          <div className={`${styles.board} ${settings.background}`}>
            <div ref={ref} className="cg-wrap" />
          </div>
        </section>

        {showSidebar && (
          <>
            <aside className={styles.control} aria-label="Управление партией">
              {game && (
                <ControlPanel game={game} onShowSettings={showSettings} onReturnToSetup={onReturnToSetup} />
              )}
            </aside>
            <aside className={styles.history} aria-labelledby="history-title">
              <header>
                <h2 id="history-title">История ходов</h2>
                <span title="Всего полуходов">{game?.moves.length ?? 0}</span>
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

      <Dialog ref={settingsDialog} heading="Настройки">
        <GameSettings value={settings} onSet={(next) => setSettings((previous) => ({ ...previous, ...next }))} />
        <DialogClose />
      </Dialog>
    </main>
  );
}
