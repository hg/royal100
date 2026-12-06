import { Suspense, useCallback, useState } from "react";
import { ChessBoard } from "./pages/ChessBoard";
import { StartNewGame } from "./pages/StartNewGame";
import { defaultConfig } from "./game/game";
import type { GameConfig } from "./game/game";
import type { StateSetter } from "./types";
import "./App.css";
import { useWasmCheck } from "./utils/wasm";
import type { SerializedState } from "./game/state";
import { HotkeyContextProvider } from "./utils/hotkeys";
import { transitionView } from "./utils/viewTransition";

const suspenseFallback = (
  <div className="fullscreen-status" role="status">Загрузка…</div>
);

const WasmUnsupported = () => (
  <main className="fullscreen-status">
    <section className="notice error">
      <strong>Ваш браузер не поддерживается</strong>
      <p>
        Перейдите на последнюю версию <a href="https://firefox.com/">Firefox</a>
        {" или "}<a href="https://google.com/chrome/">Chrome</a>.
      </p>
    </section>
  </main>
);

interface GameSession {
  config: GameConfig;
  state?: SerializedState;
}

interface AppState {
  setupConfig: GameConfig;
  session?: GameSession;
}

function GameScreens() {
  const [{ setupConfig, session }, setAppState] = useState<AppState>({
    setupConfig: defaultConfig,
  });

  const setConfig = useCallback<StateSetter<GameConfig>>((update) => {
    setAppState((current) => ({
      ...current,
      setupConfig: typeof update === "function" ? update(current.setupConfig) : update,
    }));
  }, []);

  function openGame(nextSession: GameSession) {
    transitionView("screen", () => {
      setAppState((current) => current.session ? current : {
        setupConfig: nextSession.state ? current.setupConfig : { ...nextSession.config, fen: undefined },
        session: nextSession,
      });
    });
  }

  const returnToSetup = useCallback(() => {
    transitionView("screen", () => {
      setAppState((current) => current.session === session
        ? { setupConfig: current.setupConfig }
        : current);
    });
  }, [session]);

  if (!useWasmCheck()) {
    return <WasmUnsupported />;
  }

  return session ? (
    <ChessBoard {...session} onReturnToSetup={returnToSetup} />
  ) : (
    <StartNewGame
      config={setupConfig}
      setConfig={setConfig}
      onStartGame={(config) => openGame({ config })}
      onLoadGame={(state) => openGame({ config: state.config, state })}
    />
  );
}

export const App = () => (
  <Suspense fallback={suspenseFallback}>
    <HotkeyContextProvider>
      <GameScreens />
    </HotkeyContextProvider>
  </Suspense>
);
