import { Game } from "../../../game/game";
import { useCallback, useEffect, useState } from "react";
import { notify } from "../../../utils/notices";
import { useHotkey } from "../../../utils/hotkeys";
import { addSquareKey, inputSquare, squareKeys } from "./squareInput";
import type { SquareInput } from "./squareInput";

export function useKeyboardControl(game: Game) {
  const [combo, setCombo] = useState<SquareInput>({});

  const handler = useCallback((code: string) => {
    if (!game.isAuto) {
      setCombo((prev) => addSquareKey(prev, code));
    }
  }, [game]);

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
          notify(({ board }) => board.invalidSquare, { kind: "error" });
        }
      }).catch((error) => {
        if (active) {
          console.error(error);
          notify(({ board }) => board.moveFailed, { kind: "error" });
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
