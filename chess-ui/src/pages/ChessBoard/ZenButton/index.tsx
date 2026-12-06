import { FiMaximize, FiMinimize } from "react-icons/fi";
import { hotkeys, useHotkey } from "../../../utils/hotkeys";

interface Props {
  shown: boolean;
  disabled: boolean;
  onToggle: () => void;
}

export function ZenButton({ shown, disabled, onToggle }: Props) {
  useHotkey(hotkeys.sidebar, () => {
    if (!disabled) onToggle();
  });

  return (
    <button
      type="button"
      className="icon-button"
      title={`Только доска (${hotkeys.sidebar})`}
      aria-label="Только доска"
      aria-pressed={!shown}
      disabled={disabled}
      onClick={onToggle}
    >
      {shown ? <FiMaximize aria-hidden="true" /> : <FiMinimize aria-hidden="true" />}
    </button>
  );
}
