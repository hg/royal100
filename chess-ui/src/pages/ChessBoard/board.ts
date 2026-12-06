import { Chessground } from "chessgroundx";
import type { DrawShape } from "chessgroundx/draw";
import { cloneAddressRows } from "./address";
import type { Game } from "../../game/game";
import { playMoveSound, playSelectSound } from "./sounds";
import { dimension } from "../../utils/consts";

export function attachBoard(element: HTMLElement, game: Game, onError: (error: unknown) => void) {
  let attached = true;
  const ground = Chessground(element, {
    fen: game.fen?.pieces ?? "10/10/10/10/10/10/10/10/10/10",
    geometry: dimension.dim10x10,
    variant: "chess",
    autoCastle: false,
    resizable: true,
    movable: { free: false, showDests: true, rookCastle: true },
    premovable: { enabled: false },
    events: {
      insert() {
        cloneAddressRows(element);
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
          playSelectSound(ground.state.pieces[key]);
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
    ground.set({
      fen: positionChanged ? game.fen?.pieces : undefined,
      orientation: game.bottomColor,
      turnColor: game.turnColor,
      check: game.check ?? false,
      lastMove: lastMove ? [lastMove.from, lastMove.to] : undefined,
      movable: { color: game.canMove ? game.turnColor : undefined, dests: game.destinations },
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
  const redraw = () => ground.redrawAll();
  const resizer = new ResizeObserver(redraw);
  resizer.observe(element);
  sync(true);
  redraw();

  return () => {
    attached = false;
    unsubscribe();
    resizer.disconnect();
    ground.destroy();
  };
}
