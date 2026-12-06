import styles from "./index.module.css";
import type { Settings } from "./index";

interface Props {
  type: Settings["background"];
  selected: boolean;
  onSet: (settings: Partial<Settings>) => void;
  title: string;
}

export const BackgroundButton = ({ title, type, selected, onSet }: Props) => (
  <label className={`choice ${styles.preview}`}>
    <input type="radio" name="background" checked={selected} onChange={() => onSet({ background: type })} />
    <span className={`${styles.image} ${styles[type]}`} aria-hidden="true" />
    {title}
  </label>
);
