import styles from "./index.module.css";
import type { Settings } from "./index";

interface Props {
  type: Settings["background"];
  selected: boolean;
  onSet: (settings: Partial<Settings>) => void;
  label: string;
}

export const BackgroundButton = ({ type, selected, onSet, label }: Props) => (
  <label className={`choice ${styles.preview}`}>
    <input
      type="radio"
      name="background"
      aria-label={label}
      checked={selected}
      onChange={() => onSet({ background: type })}
    />
    <span className={`${styles.image} board-preview ${type}`} aria-hidden="true" />
  </label>
);
