import { FiMaximize, FiMinimize } from "react-icons/fi";
import { hotkeys, useHotkey } from "../../../utils/hotkeys";
import { useMessages } from "../../../i18n";

interface Props {
  shown: boolean;
  disabled: boolean;
  onToggle: () => void;
}

export function ZenButton({ shown, disabled, onToggle }: Props) {
  const { board } = useMessages();
  useHotkey(hotkeys.sidebar, () => {
    if (!disabled) onToggle();
  });

  return (
    <button
      type="button"
      className="icon-button"
      title={`${board.boardOnly} (${hotkeys.sidebar})`}
      aria-label={board.boardOnly}
      aria-pressed={!shown}
      disabled={disabled}
      onClick={onToggle}
    >
      {shown ? <FiMaximize aria-hidden="true" /> : <FiMinimize aria-hidden="true" />}
    </button>
  );
}
