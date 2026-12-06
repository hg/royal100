import { Fragment } from "react";
import type { ReactNode } from "react";
import { useHotkey } from "../../utils/hotkeys";
import styles from "./index.module.css";

interface Props {
  title?: string;
  hotkey: string;
  action: () => void;
  children: ReactNode;
}

export function Hotkey({ hotkey, action, title, children }: Props) {
  useHotkey(hotkey, action);

  return (
    <Fragment>
      {children} <kbd className={styles.hotkey}>{title || hotkey}</kbd>
    </Fragment>
  );
}
