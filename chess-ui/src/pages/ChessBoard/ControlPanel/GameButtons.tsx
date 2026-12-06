import { Game } from "../../../game/game";
import {
  AiOutlineLeft,
  AiOutlineRight,
  AiOutlineRollback,
  AiOutlineSave,
} from "react-icons/ai";
import { BiHelpCircle } from "react-icons/bi";
import { FaChess, FaRegHandPeace } from "react-icons/fa";
import { FiFlag, FiSettings } from "react-icons/fi";
import { GiStopSign } from "react-icons/gi";
import { FC, Fragment, useCallback, useRef } from "react";
import { saveFile } from "../../../utils/file";
import { Dialog } from "../../../components/Dialog";
import { hotkeys, useHotkey } from "../../../utils/hotkeys";
import { notify } from "../../../utils/notices";
import styles from "./index.module.css";
import { useKeyboardControl } from "./keyboard";
import { Hotkey } from "../../../components/Hotkey";
import { formatMove } from "../MoveHistory/util";
import { useMessages } from "../../../i18n";

interface Props {
  game: Game;
}

interface ButtonsProps extends Props {
  onShowSettings: () => void;
  onReturnToSetup: () => void;
}

const Resign: FC<Props> = ({ game }) => {
  const { board, cancel } = useMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const open = useCallback(() => {
    if (dialog.current) {
      dialog.current.returnValue = "";
      dialog.current.showModal();
    }
  }, []);

  return (
    <>
      <button type="button" onClick={open}>
        <Hotkey hotkey={hotkeys.resign} action={open}>
          <FiFlag aria-hidden="true" /> {board.resign}
        </Hotkey>
      </button>
      <Dialog
        ref={dialog}
        heading={board.resignTitle}
        onClose={(event) => {
          if (event.currentTarget.returnValue === "resign") game.resign();
        }}
      >
        <p>{board.resignPrompt}</p>
        <form method="dialog" className="actions dialog-actions">
          <button value="cancel">{cancel}</button>
          <button value="resign" className="danger">{board.resign}</button>
        </form>
      </Dialog>
    </>
  );
};

function WaitingModeButtons({ game }: Props) {
  const { board } = useMessages();
  const askForDraw = useCallback(async () => {
    if (game.canOfferDraw) {
      const success = await game.offerDraw();
      if (game.isPlaying && !success) {
        notify(({ board }) => board.drawDeclined, { kind: "error" });
      }
    }
  }, [game]);

  const getHint = useCallback(async () => {
    if (!game.canMove) {
      return;
    }
    const move = await game.getHint();
    if (!game.isPlaying) {
      return;
    }
    if (!move) {
      notify(({ board }) => board.noHint, { kind: "error" });
    } else {
      notify(({ board }) => board.tryMove(formatMove(move.from), formatMove(move.to)));
    }
  }, [game]);

  return (
    <Fragment>
      {game.canMove && (
        <button type="button" className="primary" onClick={getHint}>
          <Hotkey hotkey={hotkeys.hint} action={getHint}>
            <BiHelpCircle aria-hidden="true" /> {board.hint}
          </Hotkey>
        </button>
      )}

      {game.canUndoLastMove && (
        <button type="button" onClick={game.undoLastMove}>
          <Hotkey hotkey={hotkeys.undoMove} action={game.undoLastMove}>
            <AiOutlineRollback aria-hidden="true" /> {board.undo}
          </Hotkey>
        </button>
      )}

      <Resign game={game} />

      {game.canOfferDraw && (
        <button type="button" onClick={askForDraw}>
          <Hotkey hotkey={hotkeys.offerDraw} action={askForDraw}>
            <FaRegHandPeace aria-hidden="true" /> {board.offerDraw}
          </Hotkey>
        </button>
      )}
    </Fragment>
  );
}

function ThinkingButtons({ game }: Props) {
  const { board } = useMessages();
  return (
    <button type="button" className="danger" onClick={game.stopThinking}>
      <Hotkey hotkey={hotkeys.stopThinking} action={game.stopThinking}>
        <GiStopSign aria-hidden="true" /> {board.stopThinking}
      </Hotkey>
    </button>
  );
}

const ActiveGameButtons = ({ game }: Props) =>
  game.isThinking ? (
    <ThinkingButtons game={game} />
  ) : (
    <WaitingModeButtons game={game} />
  );

function NonPlayingButtons({ game, onReturnToSetup }: Pick<ButtonsProps, "game" | "onReturnToSetup">) {
  const { board, setup } = useMessages();
  const current = game.currentMove || 0;
  const prevMove = useCallback(
    () => game.undoMove((game.currentMove || 0) - 1),
    [game]
  );
  const nextMove = useCallback(
    () => game.undoMove((game.currentMove || 0) + 1),
    [game]
  );

  return (
    <Fragment>
      <button type="button" onClick={onReturnToSetup}>
        <Hotkey hotkey={hotkeys.newGame} action={onReturnToSetup}>
          <FaChess aria-hidden="true" /> {setup.newGame}
        </Hotkey>
      </button>

      <button
        type="button"
        onClick={prevMove}
        disabled={!game.canUndo(current - 1)}
      >
        <Hotkey hotkey={hotkeys.prevMove} action={prevMove} title="←">
          <AiOutlineLeft aria-hidden="true" /> {board.previousMove}
        </Hotkey>
      </button>

      <button
        type="button"
        onClick={nextMove}
        disabled={!game.canUndo(current + 1)}
      >
        <Hotkey hotkey={hotkeys.nextMove} action={nextMove} title="→">
          <AiOutlineRight aria-hidden="true" /> {board.nextMove}
        </Hotkey>
      </button>
    </Fragment>
  );
}

export function GameButtons({ game, onShowSettings, onReturnToSetup }: ButtonsProps) {
  const { board } = useMessages();
  const saveGame = useCallback(() => {
    saveFile(JSON.stringify(game.serialize()));
    notify(({ save }) => save.saved, {
      kind: "success",
      description: ({ save }) => save.savedDetails,
      duration: 10000,
    });
    onReturnToSetup();
  }, [game, onReturnToSetup]);
  const combo = useKeyboardControl(game);

  return (
    <Fragment>
      {game.isPlaying ? (
        <ActiveGameButtons game={game} />
      ) : (
        <NonPlayingButtons game={game} onReturnToSetup={onReturnToSetup} />
      )}

      <button type="button" onClick={onShowSettings}>
        <Hotkey hotkey={hotkeys.settings} action={onShowSettings}>
          <FiSettings aria-hidden="true" /> {board.settings}
        </Hotkey>
      </button>

      {game.isReady && (
        <button type="button" onClick={saveGame}>
          <Hotkey hotkey={hotkeys.saveGame} action={saveGame}>
            <AiOutlineSave aria-hidden="true" /> {board.saveGame}
          </Hotkey>
        </button>
      )}

      {combo.file || combo.rank ? (
        <div className={styles.keys}>
          {combo.file}
          {combo.rank}
        </div>
      ) : null}
    </Fragment>
  );
}
