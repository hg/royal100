import { Game } from "../../../game/game";
import { useCallback, useEffect, useState } from "react";
import { notification } from "antd";
import { useHotkey } from "../../../utils/hotkeys";
import { addSquareKey, inputSquare, squareKeys } from "./squareInput";
import type { SquareInput } from "./squareInput";

export function useKeyboardControl(game: Game) {
  const [combo, setCombo] = useState<SquareInput>({});

  const handler = useCallback((code: string) => {
    setCombo((prev) => addSquareKey(prev, code));
  }, []);

  for (const key of squareKeys) {
    // Список не меняется от вызова к вызову
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useHotkey(key, handler);
  }

  useEffect(() => {
    const square = inputSquare(combo);
    if (square) {
      let active = true;
      game.chooseSquare(square).then((result) => {
        if (active && result === "invalid") {
          notification.error({ message: "Нет ходов в эту клетку" });
        }
      }).catch((error) => {
        if (active) {
          console.error(error);
          notification.error({ message: "Не удалось сделать ход." });
        }
      });
      const timer = setTimeout(() => setCombo({}), 500);
      return () => {
        active = false;
        clearTimeout(timer);
      };
    }
  }, [combo, game]);

  return combo;
}
