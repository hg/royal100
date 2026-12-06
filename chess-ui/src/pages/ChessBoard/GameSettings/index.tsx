import { useEffect, useLayoutEffect, useState } from "react";
import { localStore } from "../../../utils/store";
import styles from "./index.module.css";
import { BackgroundButton } from "./BackgroundButton";
import { sound } from "../audio";
import { StateSetter } from "../../../types";

interface Props {
  value: Settings;
  onSet: (settings: Partial<Settings>) => void;
}

export interface Settings {
  history: "compact" | "detailed";
  background: "blue" | "brown" | "green" | "metal" | "wood" | "gold";
  pieces: "default" | "merida" | "royal";
  sound: boolean;
  showSidebar: boolean;
  boardMargin: number;
  pieceScale: number;
}

const defaultSettings: Settings = {
  background: "gold",
  history: "detailed",
  pieces: "royal",
  sound: true,
  showSidebar: true,
  boardMargin: 8,
  pieceScale: 9,
};

export function useSettings(): [Settings, StateSetter<Settings>] {
  const [settings, setSettings] = useState<Settings>(() => {
    const stored = localStore.get<Settings>("game/settings");
    return { ...defaultSettings, ...stored };
  });

  useEffect(() => {
    localStore.set("game/settings", settings);
  }, [settings]);

  useEffect(() => {
    sound.toggle(settings.sound);
  }, [settings.sound]);

  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      "--board-margin",
      `${settings.boardMargin}px`
    );
  }, [settings.boardMargin]);

  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      "--piece-scale",
      `${settings.pieceScale}%`
    );
  }, [settings.pieceScale]);

  return [settings, setSettings];
}

const backgrounds = [
  ["brown", "Коричневый"],
  ["gold", "Золото"],
  ["wood", "Дерево"],
  ["metal", "Металл"],
  ["blue", "Синий"],
  ["green", "Зелёный"],
] as const;

const pieceSets = [
  ["royal", "Первый"],
  ["default", "Второй"],
  ["merida", "Третий"],
] as const;

export const GameSettings = ({ value, onSet }: Props) => (
  <div className={styles.settings}>
    <fieldset>
      <legend>Фон доски</legend>
      <div className={styles.previews}>
        {backgrounds.map(([type, title]) => (
          <BackgroundButton key={type} type={type} title={title} selected={value.background === type} onSet={onSet} />
        ))}
      </div>
    </fieldset>

    <div className="field">
      <label htmlFor="board-size">Размер доски</label>
      <input
        id="board-size"
        type="range"
        min={0}
        max={248}
        value={256 - value.boardMargin}
        onChange={(event) => onSet({ boardMargin: 256 - event.currentTarget.valueAsNumber })}
      />
    </div>

    <fieldset>
      <legend>Набор фигур</legend>
      <div className={styles.previews}>
        {pieceSets.map(([pieces, label]) => (
          <label className={`choice ${styles.preview}`} key={pieces}>
            <input type="radio" name="pieces" checked={value.pieces === pieces} onChange={() => onSet({ pieces })} />
            <span className={`${styles.image} ${styles[pieces]}`} aria-hidden="true" />
            {label}
          </label>
        ))}
      </div>
    </fieldset>

    <div className="field">
      <label htmlFor="piece-size">Размер фигур</label>
      <input
        id="piece-size"
        type="range"
        min={6}
        max={11}
        step={0.1}
        value={value.pieceScale}
        onChange={(event) => onSet({ pieceScale: event.currentTarget.valueAsNumber })}
      />
    </div>

    <label className="check-label">
      <input
        type="checkbox"
        checked={value.sound}
        onChange={(event) => onSet({ sound: event.currentTarget.checked })}
      />
      Включить звук
    </label>

    <div className="field">
      <label htmlFor="history-format">История ходов</label>
      <select
        id="history-format"
        value={value.history}
        onChange={(event) => onSet({ history: event.currentTarget.value as Settings["history"] })}
      >
        <option value="detailed">Подробная запись</option>
        <option value="compact">Компактная запись</option>
      </select>
    </div>
  </div>
);
