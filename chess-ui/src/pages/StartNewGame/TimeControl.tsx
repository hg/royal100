import { formatTimeInput, parseTimeInput } from "../../utils/time";
import { useMessages } from "../../i18n";
import type { Messages } from "../../i18n/en";
import styles from "./index.module.css";

interface DurationProps {
  id: string;
  value?: number;
  required?: boolean;
  onChange: (value: number | undefined) => void;
}

export function DurationInput({ id, value, required, onChange }: DurationProps) {
  const { setup } = useMessages();
  const time = value === undefined ? "" : formatTimeInput(value);
  const [hours, minutes, seconds] = time.split(":");
  return (
    <div className={styles.duration}>
      <input
        id={id}
        type="time"
        step={1}
        min={required ? "00:00:01" : undefined}
        required={required}
        value={time}
        onChange={(event) => onChange(parseTimeInput(event.currentTarget.value))}
      />
      {time && <output htmlFor={id}>{hours} {setup.hours} {minutes} {setup.minutes} {seconds} {setup.seconds}</output>}
    </div>
  );
}

function presetLabel(seconds: number, setup: Messages["setup"]) {
  if (seconds === 0) return setup.noIncrement;
  if (seconds % 3600 === 0) return `${seconds / 3600} ${setup.hours}`;
  if (seconds % 60 === 0) return `${seconds / 60} ${setup.minutes}`;
  return `${seconds} ${setup.seconds}`;
}

interface Props extends DurationProps {
  title: string;
  ranges: number[];
}

export function TimeControl({ id, title, value, onChange, required, ranges }: Props) {
  const { setup } = useMessages();
  return (
    <div className={`field ${styles.timeField}`}>
      <label htmlFor={id}>{title}</label>
      <DurationInput id={id} value={value} required={required} onChange={onChange} />
      <div className={styles.presets} role="group" aria-label={setup.presets(title)}>
        {ranges.map((seconds) => (
          <button
            key={seconds}
            type="button"
            aria-pressed={value === seconds}
            onClick={() => onChange(seconds)}
          >
            {presetLabel(seconds, setup)}
          </button>
        ))}
      </div>
    </div>
  );
}
