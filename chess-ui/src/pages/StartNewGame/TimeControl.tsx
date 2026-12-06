import { formatTimeInput, parseTimeInput } from "../../utils/time";
import styles from "./index.module.css";

interface DurationProps {
  id: string;
  value?: number;
  required?: boolean;
  onChange: (value: number | undefined) => void;
}

export function DurationInput({ id, value, required, onChange }: DurationProps) {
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
      {time && <output htmlFor={id}>{hours} ч {minutes} мин {seconds} с</output>}
    </div>
  );
}

export interface TimeRange {
  seconds: number;
  title: string;
}

interface Props extends DurationProps {
  title: string;
  ranges: TimeRange[];
}

export function TimeControl({ id, title, value, onChange, required, ranges }: Props) {
  return (
    <div className="field">
      <label htmlFor={id}>{title}</label>
      <DurationInput id={id} value={value} required={required} onChange={onChange} />
      <div className={styles.presets} role="group" aria-label={`${title}: готовые значения`}>
        {ranges.map(({ seconds, title }) => (
          <button
            key={seconds}
            type="button"
            aria-pressed={value === seconds}
            onClick={() => onChange(seconds)}
          >
            {title}
          </button>
        ))}
      </div>
    </div>
  );
}
