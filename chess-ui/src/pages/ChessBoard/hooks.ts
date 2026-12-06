import { Game, GameConfig } from "../../game/game";
import { MutableRefObject, useEffect, useReducer, useState } from "react";
import { navigate } from "wouter/use-hash-location";
import { notification } from "antd";
import { routes } from "../routes";
import { SerializedState } from "../../game/state";
import { onGameStateChanged } from "./endgame";
import { Engine } from "../../game/engine";
import { choosePromotion, confirmPrincessPromotion } from "./promotionDialog";
import { numCpus } from "../../utils/system";
import { attachBoard } from "./board";

export function useGame(
  board: MutableRefObject<HTMLDivElement | null>,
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
      notification.error({ message: "Не удалось сделать ход." });
    });
    let active = true;
    let previousState = game.state;
    const unsubscribe = game.subscribe(() => {
      refresh();
      if (game.state !== previousState) {
        previousState = game.state;
        onGameStateChanged(game);
      }
    });
    setGame(game);

    const start = state ? game.restoreGame(state) : game.newGame(config);
    start.catch(() => {
      if (active) {
        notification.error({
          message: state
            ? "Не удалось восстановить игру."
            : "Не удалось начать игру.",
        });
        navigate(routes.home);
      }
    });

    return () => {
      active = false;
      unsubscribe();
      detach();
      game.dispose();
    };
  }, [board, config, state]);

  return game;
}
