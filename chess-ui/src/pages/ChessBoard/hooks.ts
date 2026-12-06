import { Game, GameConfig } from "../../game/game";
import { MutableRefObject, useEffect, useReducer, useState } from "react";
import { navigate } from "wouter/use-hash-location";
import { notification } from "antd";
import { routes } from "../routes";
import { SerializedState } from "../../game/state";
import { onGameStateChanged } from "./endgame";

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

    const game = new Game(board.current);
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
      game.dispose();
    };
  }, [board, config, state]);

  return game;
}
