import { FiBox } from "react-icons/fi";
import { useMessages } from "../../../i18n";
import type { BoardMode } from "../board";

interface Props {
  mode: BoardMode;
  onToggle: () => void;
}

export function BoardModeButton({ mode, onToggle }: Props) {
  const { settings } = useMessages();
  return (
    <button
      type="button"
      className="icon-button"
      title={settings.threeDBoard}
      aria-label={settings.threeDBoard}
      aria-pressed={mode === "3d"}
      onClick={onToggle}
    >
      <FiBox aria-hidden="true" />
    </button>
  );
}
