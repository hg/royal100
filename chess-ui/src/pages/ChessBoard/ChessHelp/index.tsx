import { hotkeys } from "../../../utils/hotkeys";
import { useMessages } from "../../../i18n";

export function ChessHelp() {
  const { help, board, setup } = useMessages();
  const shortcuts = [
    [hotkeys.resign, board.resign],
    [hotkeys.settings, board.settings],
    [hotkeys.leaveGame, board.leaveGame],
    [hotkeys.sidebar, board.boardOnly],
    [hotkeys.newGame, setup.newGame],
    [hotkeys.stopThinking, board.stopThinking],
    [hotkeys.hint, board.hint],
    [hotkeys.undoMove, board.undo],
    [hotkeys.offerDraw, board.offerDraw],
    [hotkeys.help, help.title],
  ];

  return (
    <div className="disclosures">
      <details className="disclosure" name="help" open>
        <summary>{help.keyboardMoves}</summary>
        <p>{help.keyboardIntro}</p>
        <ol>
          <li>{help.waitForTurn}</li>
          <li>{help.enterSquare} <kbd>e</kbd><kbd>5</kbd> / <kbd>5</kbd><kbd>e</kbd>.</li>
          <li>{help.singlePiece}</li>
          <li>{help.multiplePieces}</li>
        </ol>
        <p>{help.algebraicNotation}</p>
        <h3>{help.examples}</h3>
        <p>{help.singleExample} <kbd>h</kbd><kbd>8</kbd>.</p>
        <p>{help.multipleExample} <kbd>d</kbd><kbd>6</kbd><kbd>a</kbd><kbd>3</kbd>.</p>
      </details>

      <details className="disclosure" name="help">
        <summary>{help.shortcuts}</summary>
        <p>{help.shortcutIntro}</p>
        <p>{help.shortcutAvailable}</p>
        <ul>
          {shortcuts.map(([key, label]) => (
            <li key={key}><kbd>{key}</kbd> — {label}</li>
          ))}
        </ul>
      </details>

      <details className="disclosure" name="help">
        <summary>{help.rules}</summary>
        <p>{help.noRules}</p>
      </details>
    </div>
  );
}
