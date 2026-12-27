import { Chessground } from "chessgroundx";
import type { DrawShape } from "chessgroundx/draw";
import type { Key } from "chessgroundx/types";
import { cloneAddressRows } from "./address";
import type { Game } from "../../game/game";
import { playMoveSound, playSelectSound } from "./sounds";
import { boardDimensions } from "../../utils/consts";
import { attachBoard3D, type BoardTheme } from "./board3d";

export type BoardView = Pick<Game,"fen"|"subscribe"|"move"|"moves"|"isPlaying"|"hint"|"moveChoices"|
  "currentMove"|"destinations"|"bottomColor"|"turnColor"|"check"|"canMove"> & {
    chooseSquare?: Game["chooseSquare"];
  };

export type BoardMode = "2d" | "3d";

export function attachBoard(
  element: HTMLElement,
  game: BoardView,
  onError: (error: unknown) => void,
  mode: BoardMode = "2d",
  theme: BoardTheme = "gold"
) {
  if (mode === "3d") {
    try {
      const detach3D = attachBoard3D(element, game, onError, theme);
      if (detach3D) return detach3D;
    } catch (error) {
      console.error(error);
    }
    // WebGL unavailable: fall back to the 2D board.
  }
  return attachBoard2D(element, game, onError);
}

function attachBoard2D(element: HTMLElement, game: BoardView, onError: (error: unknown) => void) {
  let attached = true;
  const ground = Chessground(element, {
    fen: game.fen?.pieces ?? "10/10/10/10/10/10/10/10/10/10",
    dimensions: boardDimensions,
    autoCastle: false,
    movable: { free: false, showDests: true, rookCastle: true },
    premovable: { enabled: false },
    events: {
      insert({ container }) {
        cloneAddressRows(container);
      },
      move(from, to) {
        if (attached) {
          game.move(from, to).then(
            (moved) => { if (!moved) sync(true); },
            (error) => { sync(true); onError(error); }
          );
        }
      },
      select(key) {
        if (attached) {
          playSelectSound(ground.state.boardState.pieces.get(key));
        }
      },
    },
  });

  let renderedFen = game.fen;
  let previousMoveCount = game.moves.length;
  let wasPlaying = game.isPlaying;
  let hint = game.hint;
  let choices = game.moveChoices;
  let reviewedMove: number | undefined;

  function sync(force = false) {
    if (!attached) {
      return;
    }
    const positionChanged = force || renderedFen !== game.fen;
    const lastMove = game.moves[game.currentMove ?? game.moves.length - 1];
    const reviewing = game.isPlaying ? undefined : game.currentMove;
    if (wasPlaying && game.moves.length > previousMoveCount && lastMove) {
      playMoveSound(lastMove.captured);
    }
    previousMoveCount = game.moves.length;
    wasPlaying = game.isPlaying;
    renderedFen = game.fen;
    const destinations = game.destinations;
    ground.set({
      fen: positionChanged ? game.fen?.pieces : undefined,
      orientation: game.bottomColor,
      turnColor: game.turnColor,
      check: game.check ?? false,
      lastMove: lastMove ? [lastMove.from, lastMove.to] : undefined,
      movable: {
        color: game.canMove ? game.turnColor : undefined,
        dests: destinations && new Map(Object.entries(destinations) as [Key, Key[]][]),
      },
    });

    if (positionChanged || hint !== game.hint || choices !== game.moveChoices || reviewedMove !== reviewing) {
      hint = game.hint;
      choices = game.moveChoices;
      reviewedMove = reviewing;
      let shapes: DrawShape[] = [];
      if (hint) {
        ground.selectSquare(hint.from);
        shapes = [{ orig: hint.from, dest: hint.to, brush: "green" }];
      } else if (choices) {
        const { sources, target } = choices;
        shapes = sources.map((orig) => ({ orig, dest: target, brush: "blue" }));
      } else if (reviewing !== undefined && lastMove) {
        shapes = [{ orig: lastMove.from, dest: lastMove.to, brush: "blue" }];
      }
      ground.setAutoShapes(shapes);
    }
  }

  const unsubscribe = game.subscribe(() => sync());
  sync(true);

  return () => {
    attached = false;
    unsubscribe();
    ground.destroy();
  };
}
