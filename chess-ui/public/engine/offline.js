// Use the initial thread count requested by the session.
importScripts("/engine/royal100.js");
let ready;
self.onmessage = event => {
  const threads = Number(/^setoption name Threads value (\d+)$/.exec(event.data)?.[1] || 1);
  ready ??= Royal100({threads}).then(engine => {
    engine.addMessageListener(line => self.postMessage(line));
    return engine;
  });
  ready.then(engine => engine.postMessage(event.data)).catch(() => self.postMessage("error worker"));
};
