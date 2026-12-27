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

const backgrounds = [
  "olive",
  "brown",
  "gold",
  "wood",
  "metal",
  "blue",
  "green",
  "spring",
  "summer",
  "autumn",
  "winter",
  "periwinkle",
] as const;

const pieceSets = ["royal", "default", "merida"] as const;

export interface Settings {
  history: "compact" | "detailed";
  background: (typeof backgrounds)[number];
  pieces: (typeof pieceSets)[number];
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

export function GameSettings({ value, onSet }: Props) {
  const { settings } = useMessages();
  return (
    <div className={styles.settings}>
      <fieldset>
        <legend>{settings.background}</legend>
        <div className={styles.previews}>
          {backgrounds.map((type, index) => (
            <BackgroundButton
              key={type}
              type={type}
              label={`${settings.background} ${index + 1}`}
              selected={value.background === type}
              onSet={onSet}
            />
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>{settings.pieceSet}</legend>
        <div className={styles.previews}>
          {pieceSets.map((pieces, index) => (
            <label className={`choice ${styles.preview}`} key={pieces}>
              <input
                type="radio"
                name="pieces"
                aria-label={`${settings.pieceSet} ${index + 1}`}
                checked={value.pieces === pieces}
                onChange={() => onSet({ pieces })}
              />
              <span className={`${styles.image} ${styles[pieces]}`} aria-hidden="true" />
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
