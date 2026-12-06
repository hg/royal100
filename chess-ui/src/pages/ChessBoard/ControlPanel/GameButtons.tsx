import { Game } from "../../../game/game";
import { Button, message, Modal, notification, Popconfirm } from "antd";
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
import React, { FC, Fragment, useCallback } from "react";
import { navigate } from "wouter/use-hash-location";
import { routes } from "../../routes";
import { saveFile } from "../../../utils/file";
import { confirmMsg } from "../../../utils/dialogs";
import { hotkeys } from "../../../utils/hotkeys";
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

const resignMsg = "Вы действительно хотите сдаться?";

const Resign: FC<Props> = ({ game }) => {
  const confirmResignation = useCallback(
    () => confirmMsg(resignMsg).then(game.resign, () => undefined),
    [game]
  );

  return (
    <Popconfirm title={resignMsg} onConfirm={game.resign}>
      <Button size="large" block>
        <Hotkey hotkey={hotkeys.resign} action={confirmResignation}>
          <FiFlag className="icon" /> Сдаться
        </Hotkey>
      </Button>
    </Popconfirm>
  );
};

function WaitingModeButtons({ game }: Props) {
  const askForDraw = useCallback(async () => {
    if (game.canOfferDraw) {
      const success = await game.offerDraw();
      if (game.isPlaying && !success) {
        Modal.error({ title: "Компьютер отказался принимать ничью." });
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
      message.error({ content: "Хороших ходов нет" });
    } else {
      notification.info({ message: `Попробуйте ${formatMove(move.from)}—${formatMove(move.to)}` });
    }
  }, [game]);

  return (
    <Fragment>
      {game.canMove && (
        <Button size="large" type="primary" block onClick={getHint}>
          <Hotkey hotkey={hotkeys.hint} action={getHint}>
            <BiHelpCircle className="icon" /> Подсказка
          </Hotkey>
        </Button>
      )}

      {game.canUndoLastMove && (
        <Button size="large" block onClick={game.undoLastMove}>
          <Hotkey hotkey={hotkeys.undoMove} action={game.undoLastMove}>
            <AiOutlineRollback className="icon" /> Отменить ход
          </Hotkey>
        </Button>
      )}

      <Resign game={game} />

      {game.canOfferDraw && (
        <Button size="large" block onClick={askForDraw}>
          <Hotkey hotkey={hotkeys.offerDraw} action={askForDraw}>
            <FaRegHandPeace className="icon" /> Предложить ничью
          </Hotkey>
        </Button>
      )}
    </Fragment>
  );
}

const ThinkingButtons = ({ game }: Props) => (
  <Button size="large" block danger onClick={game.stopThinking}>
    <Hotkey hotkey={hotkeys.stopThinking} action={game.stopThinking}>
      <GiStopSign className="icon" /> Остановить поиск
    </Hotkey>
  </Button>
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

  game.stop();
  navigate(routes.home, { replace: true });

  notification.success({
    message: "Игра сохранена",
    description:
      "Загрузите сохранение на главном экране, чтобы продолжить игру.",
    duration: 10,
  });
}

function NonPlayingButtons({ game }: Props) {
  const newGame = useCallback(() => navigate(routes.home), []);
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
      <Button size="large" block onClick={newGame}>
        <Hotkey hotkey={hotkeys.newGame} action={newGame}>
          <FaChess className="icon" /> Новая партия
        </Hotkey>
      </Button>

      <Button
        size="large"
        block
        onClick={prevMove}
        disabled={!game.canUndo(current - 1)}
      >
        <Hotkey hotkey={hotkeys.prevMove} action={prevMove} title="←">
          <AiOutlineLeft className="icon" /> Предыдущий ход
        </Hotkey>
      </Button>

      <Button
        size="large"
        block
        onClick={nextMove}
        disabled={!game.canUndo(current + 1)}
      >
        <Hotkey hotkey={hotkeys.nextMove} action={nextMove} title="→">
          <AiOutlineRight className="icon" /> Следующий ход
        </Hotkey>
      </Button>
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

      <Button size="large" block onClick={onShowSettings}>
        <Hotkey hotkey={hotkeys.settings} action={onShowSettings}>
          <FiSettings className="icon" /> Настройки
        </Hotkey>
      </Button>

      {game.isReady && (
        <Button size="large" block onClick={saveGame}>
          <Hotkey hotkey={hotkeys.saveGame} action={saveGame}>
            <AiOutlineSave className="icon" /> Отложить игру
          </Hotkey>
        </Button>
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
