import { useMessages } from "../../i18n";
import type { Messages } from "../../i18n/en";
import styles from "./index.module.css";

function presetLabel(seconds: number, setup: Messages["setup"]) {
  if (seconds % 3600 === 0) return `${seconds / 3600} ${setup.hours}`;
  if (seconds % 60 === 0) return `${seconds / 60} ${setup.minutes}`;
  return `${seconds} ${setup.seconds}`;
}

interface Props {
  title: string;
  value: number;
  onChange: (value: number) => void;
  ranges: number[];
  zeroLabel: string;
}

export function TimeControl({ title, value, onChange, ranges, zeroLabel }: Props) {
  const { setup } = useMessages();
  return (
    <fieldset className={`field ${styles.timeField}`}>
      <legend>{title}</legend>
      <div className={styles.presets}>
        {ranges.map((seconds) => (
          <button
            key={seconds}
            type="button"
            aria-pressed={value === seconds}
            onClick={() => onChange(seconds)}
          >
            {seconds === 0 ? zeroLabel : presetLabel(seconds, setup)}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
