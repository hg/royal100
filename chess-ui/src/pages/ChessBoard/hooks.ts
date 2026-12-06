import { Game, GameConfig } from "../../game/game";
import { useEffect, useReducer, useState } from "react";
import type { RefObject } from "react";
import { navigate } from "wouter/use-hash-location";
import { notify } from "../../utils/notices";
import { routes } from "../routes";
import { SerializedState } from "../../game/state";
import { onGameStateChanged } from "./endgame";
import { Engine } from "../../game/engine";
import { choosePromotion, confirmPrincessPromotion } from "./promotionDialog";
import { numCpus } from "../../utils/system";
import { attachBoard } from "./board";

export function useGame(
  board: RefObject<HTMLDivElement | null>,
  config: GameConfig,
  state?: SerializedState
) {
  const [game, setGame] = useState<Game | undefined>(undefined);
  const [, refresh] = useReducer((revision: number) => revision + 1, 0);

  useEffect(() => {
    if (!board.current) {
      return;
    }

    const game = new Game({
      createEngine: (clocks) => new Engine(clocks, () => Royal100(), numCpus()),
      choosePromotion,
      confirmPrincessPromotion,
    });
    const detach = attachBoard(board.current, game, (error) => {
      console.error(error);
      notify("Не удалось сделать ход.", { kind: "error" });
    });
    const session = new AbortController();
    let previousState = game.state;
    const unsubscribe = game.subscribe(() => {
      refresh();
      if (game.state !== previousState) {
        previousState = game.state;
        onGameStateChanged(game, session.signal);
      }
    });
    setGame(game);

    // Avoid starting a worker for the session immediately disposed by Strict Mode.
    queueMicrotask(() => {
      if (session.signal.aborted) return;
      const start = state ? game.restoreGame(state) : game.newGame(config);
      start.catch(() => {
        if (!session.signal.aborted) {
          notify(
            state ? "Не удалось восстановить игру." : "Не удалось начать игру.",
            { kind: "error" }
          );
          navigate(routes.home);
        }
      });
    });

    return () => {
      session.abort();
      unsubscribe();
      detach();
      game.dispose();
    };
  }, [board, config, state]);

  return game;
}
