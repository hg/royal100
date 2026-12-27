import { FiVolume2, FiVolumeX } from "react-icons/fi";
import { useMessages } from "../../../i18n";

interface Props {
  enabled: boolean;
  onToggle: () => void;
}

export function SoundButton({ enabled, onToggle }: Props) {
  const { settings } = useMessages();
  const Icon = enabled ? FiVolume2 : FiVolumeX;

  return (
    <button
      type="button"
      className="icon-button"
      title={settings.sound}
      aria-label={settings.sound}
      aria-pressed={enabled}
      onClick={onToggle}
    >
      <Icon aria-hidden="true" />
    </button>
  );
}
