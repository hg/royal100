import { Fragment, Suspense, useState } from "react";
import { Route, Router } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { ChessBoard } from "./pages/ChessBoard";
import { StartNewGame } from "./pages/StartNewGame";
import { routes } from "./pages/routes";
import { defaultConfig } from "./game/game";
import "./App.css";
import { useWasmCheck } from "./utils/wasm";
import { SerializedState } from "./game/state";
import { HotkeyContextProvider } from "./utils/hotkeys";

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

function AppRoutes() {
  const [config, setConfig] = useState(defaultConfig);
  const [state, setState] = useState<SerializedState>();

  if (!useWasmCheck()) {
    return <WasmUnsupported />;
  }

  return (
    <Fragment>
      <Route path={`${routes.chess}/*?`}>
        <ChessBoard config={config} state={state} />
      </Route>
      <Route path={routes.home}>
        <StartNewGame
          config={config}
          setConfig={setConfig}
          onLoadState={setState}
        />
      </Route>
    </Fragment>
  );
}

export const App = () => (
  <Router hook={useHashLocation}>
    <Suspense fallback={suspenseFallback}>
      <HotkeyContextProvider>
        <AppRoutes />
      </HotkeyContextProvider>
    </Suspense>
  </Router>
);
