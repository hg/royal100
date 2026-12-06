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
import { navigateTo, routes } from "../../routes";
import { saveFile } from "../../../utils/file";
import { Dialog } from "../../../components/Dialog";
import { hotkeys, useHotkey } from "../../../utils/hotkeys";
import { notify } from "../../../utils/notices";
import styles from "./index.module.css";
import { useKeyboardControl } from "./keyboard";
import { Hotkey } from "../../../components/Hotkey";
import { formatMove } from "../MoveHistory/util";

interface Props {
  game: Game;
}

interface ButtonsProps extends Props {
  onShowSettings: () => void;
}

const Resign: FC<Props> = ({ game }) => {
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
          <FiFlag aria-hidden="true" /> Сдаться
        </Hotkey>
      </button>
      <Dialog
        ref={dialog}
        heading="Сдаться?"
        onClose={(event) => {
          if (event.currentTarget.returnValue === "resign") game.resign();
        }}
      >
        <p>Вы действительно хотите сдаться?</p>
        <form method="dialog" className="actions dialog-actions">
          <button value="cancel">Отмена</button>
          <button value="resign" className="danger">Сдаться</button>
        </form>
      </Dialog>
    </>
  );
};

function WaitingModeButtons({ game }: Props) {
  const askForDraw = useCallback(async () => {
    if (game.canOfferDraw) {
      const success = await game.offerDraw();
      if (game.isPlaying && !success) {
        notify("Компьютер отказался принимать ничью.", { kind: "error" });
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
      notify("Хороших ходов нет", { kind: "error" });
    } else {
      notify(`Попробуйте ${formatMove(move.from)}—${formatMove(move.to)}`);
    }
  }, [game]);

  return (
    <Fragment>
      {game.canMove && (
        <button type="button" className="primary" onClick={getHint}>
          <Hotkey hotkey={hotkeys.hint} action={getHint}>
            <BiHelpCircle aria-hidden="true" /> Подсказка
          </Hotkey>
        </button>
      )}

      {game.canUndoLastMove && (
        <button type="button" onClick={game.undoLastMove}>
          <Hotkey hotkey={hotkeys.undoMove} action={game.undoLastMove}>
            <AiOutlineRollback aria-hidden="true" /> Отменить ход
          </Hotkey>
        </button>
      )}

      <Resign game={game} />

      {game.canOfferDraw && (
        <button type="button" onClick={askForDraw}>
          <Hotkey hotkey={hotkeys.offerDraw} action={askForDraw}>
            <FaRegHandPeace aria-hidden="true" /> Предложить ничью
          </Hotkey>
        </button>
      )}
    </Fragment>
  );
}

const ThinkingButtons = ({ game }: Props) => (
  <button type="button" className="danger" onClick={game.stopThinking}>
    <Hotkey hotkey={hotkeys.stopThinking} action={game.stopThinking}>
      <GiStopSign aria-hidden="true" /> Остановить поиск
    </Hotkey>
  </button>
);

const ActiveGameButtons = ({ game }: Props) =>
  game.isThinking ? (
    <ThinkingButtons game={game} />
  ) : (
    <WaitingModeButtons game={game} />
  );

async function save(game: Game) {
  const state = JSON.stringify(game.serialize());
  saveFile(state);

  navigateTo(routes.home, {
    replace: true,
    prepare: () => {
      notify("Игра сохранена", {
        kind: "success",
        description:
          "Загрузите сохранение на главном экране, чтобы продолжить игру.",
        duration: 10000,
      });
    },
  });
}

function NonPlayingButtons({ game }: Props) {
  const newGame = useCallback(() => navigateTo(routes.home), []);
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
      <button type="button" onClick={newGame}>
        <Hotkey hotkey={hotkeys.newGame} action={newGame}>
          <FaChess aria-hidden="true" /> Новая партия
        </Hotkey>
      </button>

      <button
        type="button"
        onClick={prevMove}
        disabled={!game.canUndo(current - 1)}
      >
        <Hotkey hotkey={hotkeys.prevMove} action={prevMove} title="←">
          <AiOutlineLeft aria-hidden="true" /> Предыдущий ход
        </Hotkey>
      </button>

      <button
        type="button"
        onClick={nextMove}
        disabled={!game.canUndo(current + 1)}
      >
        <Hotkey hotkey={hotkeys.nextMove} action={nextMove} title="→">
          <AiOutlineRight aria-hidden="true" /> Следующий ход
        </Hotkey>
      </button>
    </Fragment>
  );
}

export function GameButtons({ game, onShowSettings }: ButtonsProps) {
  const saveGame = useCallback(() => save(game), [game]);
  const combo = useKeyboardControl(game);

  return (
    <Fragment>
      {game.isPlaying ? (
        <ActiveGameButtons game={game} />
      ) : (
        <NonPlayingButtons game={game} />
      )}

      <button type="button" onClick={onShowSettings}>
        <Hotkey hotkey={hotkeys.settings} action={onShowSettings}>
          <FiSettings aria-hidden="true" /> Настройки
        </Hotkey>
      </button>

      {game.isReady && (
        <button type="button" onClick={saveGame}>
          <Hotkey hotkey={hotkeys.saveGame} action={saveGame}>
            <AiOutlineSave aria-hidden="true" /> Отложить игру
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
