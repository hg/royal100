import { GameSettings, Settings } from "../GameSettings";
import { ControlPanel } from "../ControlPanel";
import { Game } from "../../../game/game";
import React, { useState } from "react";
import { StateSetter } from "../../../types";

interface Props {
  game: Game;
  settings: Settings;
  setSettings: StateSetter<Settings>;
}

export function LeftSidebar({ game, settings, setSettings }: Props) {
  const [showSettings, setShowSettings] = useState(false);

  return showSettings ? (
    <GameSettings
      value={settings}
      onSet={(next) => setSettings({ ...settings, ...next })}
      onHide={() => setShowSettings(false)}
    />
  ) : (
    <ControlPanel game={game} onShowSettings={() => setShowSettings(true)} />
  );
}
