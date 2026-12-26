import { Suspense, useCallback, useLayoutEffect, useState } from "react";
import { ChessBoard } from "./pages/ChessBoard";
import { StartNewGame } from "./pages/StartNewGame";
import { defaultConfig } from "./game/game";
import type { GameConfig } from "./game/game";
import type { StateSetter } from "./types";
import "./App.css";
import { useWasmCheck } from "./utils/wasm";
import type { SerializedState } from "./game/state";
import { requestGameStoragePersistence } from "./game/savedGames";
import { HotkeyContextProvider } from "./utils/hotkeys";
import { transitionView } from "./utils/viewTransition";
import { useLocale, useMessages } from "./i18n";
import { LanguageSelector } from "./components/LanguageSelector";

function WasmUnsupported() {
  const messages = useMessages();
  return (
    <main className="fullscreen-status">
      <LanguageSelector />
      <section className="notice error">
        <strong>{messages.unsupportedBrowser}</strong>
        <p>
          {messages.updateBrowser} <a href="https://firefox.com/">Firefox</a>
          {" "}{messages.or} <a href="https://google.com/chrome/">Chrome</a>.
        </p>
      </section>
    </main>
  );
}

interface GameSession {
  config: GameConfig;
  state?: SerializedState;
}

function Offline(props: GameSession & { onReturnToSetup: () => void }) {
  return useWasmCheck() ? <ChessBoard {...props} /> : <WasmUnsupported />;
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
    void requestGameStoragePersistence();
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

  return session ? (
    <Offline {...session} onReturnToSetup={returnToSetup} />
  ) : (
    <StartNewGame
      config={setupConfig}
      setConfig={setConfig}
      onStartGame={(config) => openGame({ config })}
      onLoadGame={(state) => openGame({ config: state.config, state })}
    />
  );
}

export function App() {
  const locale = useLocale();
  const { appName, loading } = useMessages();

  useLayoutEffect(() => {
    document.documentElement.lang = locale;
    document.title = appName;
  }, [locale, appName]);

  return (
    <Suspense fallback={<div className="fullscreen-status" role="status">{loading}</div>}>
      <HotkeyContextProvider>
        <GameScreens />
      </HotkeyContextProvider>
    </Suspense>
  );
}
