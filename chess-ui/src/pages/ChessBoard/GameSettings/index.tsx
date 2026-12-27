import { useEffect, useLayoutEffect, useState } from "react";
import { localStore } from "../../../utils/store";
import styles from "./index.module.css";
import { BackgroundButton } from "./BackgroundButton";
import { sound } from "../audio";
import { StateSetter } from "../../../types";
import { useMessages } from "../../../i18n";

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
  boardMode: "2d" | "3d";
}

const defaultSettings: Settings = {
  background: "gold",
  history: "detailed",
  pieces: "royal",
  sound: true,
  showSidebar: true,
  boardMargin: 8,
  pieceScale: 9,
  boardMode: "2d",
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

const backgrounds = ["brown", "gold", "wood", "metal", "blue", "green"] as const;
const pieceSets = ["royal", "default", "merida"] as const;

const boardModes = ["2d", "3d"] as const;

export function GameSettings({ value, onSet }: Props) {
  const { settings, history } = useMessages();
  return (
    <div className={styles.settings}>
      <fieldset>
        <legend>{settings.boardType}</legend>
        <div className={styles.modes}>
          {boardModes.map((mode) => (
            <label className="choice" key={mode}>
              <input
                type="radio"
                name="boardMode"
                checked={value.boardMode === mode}
                onChange={() => onSet({ boardMode: mode })}
              />
              {mode === "2d" ? settings.twoD : settings.threeD}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>{settings.background}</legend>
        <div className={styles.previews}>
          {backgrounds.map((type) => (
            <BackgroundButton
              key={type}
              type={type}
              title={settings.backgrounds[type]}
              selected={value.background === type}
              onSet={onSet}
            />
          ))}
        </div>
      </fieldset>

      <div className="field">
        <label htmlFor="board-size">{settings.boardSize}</label>
        <input
          id="board-size"
          type="range"
          min={0}
          max={248}
          value={256 - value.boardMargin}
          onChange={(event) => onSet({ boardMargin: 256 - event.currentTarget.valueAsNumber })}
        />
      </div>

      <fieldset disabled={value.boardMode === "3d"}>
        <legend>{settings.pieceSet}</legend>
        <div className={styles.previews}>
          {pieceSets.map((pieces) => (
            <label className={`choice ${styles.preview}`} key={pieces}>
              <input type="radio" name="pieces" checked={value.pieces === pieces} onChange={() => onSet({ pieces })} />
              <span className={`${styles.image} ${styles[pieces]}`} aria-hidden="true" />
              {settings.pieceSets[pieces]}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="field">
        <label htmlFor="piece-size">{settings.pieceSize}</label>
        <input
          id="piece-size"
          type="range"
          disabled={value.boardMode === "3d"}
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
        {settings.sound}
      </label>

      <div className="field">
        <label htmlFor="history-format">{history.title}</label>
        <select
          id="history-format"
          value={value.history}
          onChange={(event) => onSet({ history: event.currentTarget.value as Settings["history"] })}
        >
          <option value="detailed">{settings.detailed}</option>
          <option value="compact">{settings.compact}</option>
        </select>
      </div>
    </div>
  );
}
