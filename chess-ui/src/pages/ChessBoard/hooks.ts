import { Game, GameConfig } from "../../game/game";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { RefObject } from "react";
import { notify } from "../../utils/notices";
import { confirmDialog } from "../../utils/dialogs";
import { getMessages } from "../../i18n";
import { createSavedGameWriter } from "../../game/savedGames";
import { SerializedState } from "../../game/state";
import { onGameStateChanged } from "./endgame";
import { Engine, offlineWorker } from "../../game/engine";
import { choosePromotion, confirmPrincessPromotion } from "./promotionDialog";
import { numCpus } from "../../utils/system";
import { attachBoard } from "./board";

export function useGame(
  board: RefObject<HTMLDivElement | null>,
  config: GameConfig,
  state: SerializedState | undefined,
  onReturnToSetup: () => void
) {
  const [game, setGame] = useState<Game | undefined>(undefined);
  const [saveFailed, setSaveFailed] = useState(false);
  const [, refresh] = useReducer((revision: number) => revision + 1, 0);
  const exitGame = useRef<() => void>(onReturnToSetup);
  const leaveGame = useCallback(() => exitGame.current(), []);

  useEffect(() => {
    if (!board.current) {
      return;
    }

    const game = new Game({
      createEngine: (clocks) => new Engine(clocks, offlineWorker, numCpus()),
      choosePromotion,
      confirmPrincessPromotion,
    });
    const detach = attachBoard(board.current, game, (error) => {
      console.error(error);
      notify(({ board }) => board.moveFailed, { kind: "error" });
    });
    const session = new AbortController();
    const writeSave = createSavedGameWriter();
    let lastSave: Promise<boolean> | undefined;
    let failed = false;
    let leaving = false;
    let revision: number | undefined;
    let writeNumber=0;
    let previousState = game.state;

    function checkpoint() {
      const number=++writeNumber;
      lastSave = writeSave(game.serialize()).then(
        () => {
          if (number!==writeNumber) return true;
          failed = false;
          if (!session.signal.aborted) setSaveFailed(false);
          return true;
        },
        (error) => {
          if (number!==writeNumber) return false;
          console.error(error);
          failed = true;
          if (!session.signal.aborted) setSaveFailed(true);
          return false;
        }
      );
      return lastSave;
    }

    function saveClocks() {
      // Clock changes alone must not create a copy of a game that was just opened.
      if (lastSave && (failed || game.clocks.white.isActive || game.clocks.black.isActive)) {
        return checkpoint();
      }
      return lastSave;
    }

    function onVisibilityChange() {
      if (document.visibilityState === "hidden") void saveClocks();
    }

    exitGame.current = async () => {
      if (leaving) return;
      leaving = true;
      try {
        game.beginExit();
        const saved = lastSave && game.isReady ? await checkpoint() : await lastSave;
        if (session.signal.aborted) return;
        if (saved !== false || await confirmDialog(getMessages().save.leaveUnsaved, undefined, session.signal)) {
          onReturnToSetup();
          return;
        }
      } catch (error) {
        if (!session.signal.aborted) console.error(error);
      }
      leaving = false;
      if (location.pathname!=="/") history.pushState(null,"","/");
      await game.cancelExit();
    };

    const unsubscribe = game.subscribe(() => {
      refresh();
      const stateChanged = game.state !== previousState;
      if (game.isReady && !leaving) {
        // A restore sets the baseline; only later play or a result change forks the save.
        if (revision === undefined ? !state : game.checkpointRevision !== revision || stateChanged) {
          void checkpoint();
        }
        revision = game.checkpointRevision;
      }
      if (stateChanged) {
        previousState = game.state;
        onGameStateChanged(game, session.signal);
      }
    });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("offline-exit", leaveGame);
    setGame(game);

    // Avoid starting a worker for the session immediately disposed by Strict Mode.
    queueMicrotask(() => {
      if (session.signal.aborted) return;
      const start = state ? game.restoreGame(state) : game.newGame(config);
      start.catch(() => {
        if (!session.signal.aborted) {
          notify(({ board }) => state ? board.restoreFailed : board.startFailed, { kind: "error" });
          onReturnToSetup();
        }
      });
    });

    return () => {
      session.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("offline-exit", leaveGame);
      exitGame.current = onReturnToSetup;
      unsubscribe();
      detach();
      game.dispose();
    };
  }, [board, config, state, onReturnToSetup]);

  return { game, leaveGame, saveFailed };
}
