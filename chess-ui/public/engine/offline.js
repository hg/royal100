// A classic worker keeps Emscripten, its nested pthreads and synchronous
// command handling away from the clock and watchdog on the UI thread.
importScripts("/engine/royal100.js");
const ready = Royal100({
  locateFile: name => `/engine/${name}`,
  mainScriptUrlOrBlob: new URL("/engine/royal100.js", self.location.href).href,
}).then(engine => {
  engine.addMessageListener(line => self.postMessage(line));
  return engine;
});
self.onmessage = event => {
  ready.then(engine => engine.postMessage(event.data)).catch(() => self.postMessage("error worker"));
};
