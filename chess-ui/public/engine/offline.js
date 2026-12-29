// Choose before fetching WASM. Fixed-depth sessions request one thread.
// An explicit mode is reserved for the browser compatibility suites.
importScripts("/engine/royal100.js");
let ready;
self.onmessage = event => {
  const mode = self.name || "auto";
  const threads = Number(/^setoption name Threads value (\d+)$/.exec(event.data)?.[1] || 1);
  ready ??= Royal100({mode, threads}).then(engine => {
    if (mode !== "auto" && mode !== engine.mode) {
      engine.terminate();
      throw Error("Unexpected engine mode");
    }
    engine.addMessageListener(line => self.postMessage(line));
    return engine;
  });
  ready.then(engine => engine.postMessage(event.data)).catch(() => self.postMessage("error worker"));
};
