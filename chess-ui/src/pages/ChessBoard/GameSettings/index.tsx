import { useEffect, useState } from "react";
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
}

const defaultSettings: Settings = {
  background: "gold",
  history: "detailed",
  pieces: "royal",
  sound: true,
  showSidebar: true,
};

export function useSettings(): [Settings, StateSetter<Settings>] {
  const [settings, setSettings] = useState<Settings>(() => {
    const stored = localStore.get<Partial<Settings>>("game/settings");
    const merged = { ...defaultSettings, ...stored };
    return {
      background: merged.background,
      history: merged.history,
      pieces: merged.pieces,
      sound: merged.sound,
      showSidebar: merged.showSidebar,
    };
  });

  useEffect(() => {
    localStore.set("game/settings", settings);
  }, [settings]);

  useEffect(() => {
    sound.toggle(settings.sound);
  }, [settings.sound]);

  return [settings, setSettings];
}

const backgrounds = ["brown", "gold", "wood", "metal", "blue", "green"] as const;
const pieceSets = ["royal", "default", "merida"] as const;

export function GameSettings({ value, onSet }: Props) {
  const { settings } = useMessages();
  return (
    <div className={styles.settings}>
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

      <fieldset>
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
    </div>
  );
}
