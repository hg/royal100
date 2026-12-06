import { Fragment } from "react";
import type { FC } from "react";
import { hotkeys } from "../../../utils/hotkeys";

const HelpKeyboardMoves: FC = () => (
  <Fragment>
    <p>Ходить фигурами можно с клавиатуры без использования мыши. Для этого:</p>

    <ol>
      <li>Дождитесь своего хода.</li>
      <li>
        Введите координаты целевой клетки, в которую желаете ходить.
        Последовательность клавиш не играет роли: для клетки <code>e5</code>
        можно нажать как <kbd>e</kbd>
        <kbd>5</kbd>, так и <kbd>5</kbd>
        <kbd>e</kbd>.
      </li>
      <li>
        Если в клетку может ходить одна фигура, она будет перемещена на
        введённый адрес.
      </li>
      <li>
        Если в клетку может ходить несколько фигур, они будут отмечены на доске.
        Введите координаты одной из фигур (аналогично предыдущему шагу), и она
        будет перемещена.
      </li>
    </ol>

    <p>
      То есть, ввод ходов осуществляется по схеме, похожей на алгебраическую
      шахматную нотацию.
    </p>

    <h3>Примеры</h3>

    <p>
      Вы хотите переместить фигуру <code>c3</code> в клетку <code>h8</code>, и в эту клетку
      может ходить только <code>c3</code>. Вам нужно нажать <kbd>h</kbd>
      <kbd>8</kbd>.
    </p>

    <p>
      Вы хотите переместить фигуру <code>a3</code> в клетку <code>d6</code>, и в эту клетку
      может ходить <code>a3</code> либо <code>j6</code>. Вам нужно нажать <kbd>d</kbd>
      <kbd>6</kbd>
      <kbd>a</kbd>
      <kbd>3</kbd>.
    </p>
  </Fragment>
);

const HelpHotkeys: FC = () => (
  <Fragment>
    <p>
      Каждую кнопку на экране, содержащую значок клавиши (<kbd>K</kbd>), можно
      вызвать нажатием соответствующей клавиши на клавиатуре.
    </p>
    <p>Функция доступна, только пока кнопка отображается на экране.</p>
    <ul>
      <li>
        <kbd>{hotkeys.resign}</kbd> — сдать игру
      </li>
      <li>
        <kbd>{hotkeys.settings}</kbd> — показать настройки
      </li>
      <li>
        <kbd>{hotkeys.saveGame}</kbd> — сохранить игру и продолжить позже
      </li>
      <li>
        <kbd>{hotkeys.sidebar}</kbd> — убрать лишнее и оставить только доску
      </li>
      <li>
        <kbd>{hotkeys.newGame}</kbd> — начать новую игру
      </li>
      <li>
        <kbd>{hotkeys.stopThinking}</kbd> — принудить сделать ход
      </li>
      <li>
        <kbd>{hotkeys.hint}</kbd> — запросить подсказку
      </li>
      <li>
        <kbd>{hotkeys.undoMove}</kbd> — отменить ход
      </li>
      <li>
        <kbd>{hotkeys.offerDraw}</kbd> — запросить ничью
      </li>
      <li>
        <kbd>{hotkeys.help}</kbd> — показать справку
      </li>
    </ul>
  </Fragment>
);

export const ChessHelp: FC = () => (
  <div className="disclosures">
    <details className="disclosure" name="help" open>
      <summary>Ходы с клавиатуры</summary>
      <HelpKeyboardMoves />
    </details>

    <details className="disclosure" name="help">
      <summary>Горячие клавиши</summary>
      <HelpHotkeys />
    </details>

    <details className="disclosure" name="help">
      <summary>Правила игры</summary>
      <p>Справки по правилам пока нет.</p>
    </details>
  </div>
);
