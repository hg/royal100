// Classic browser script and CommonJS entry point. Compilation, allocation,
// search and WASI thread startup all happen off the caller's event loop.
const Royal100 = (() => {
  const node = typeof process === "object" && !!process.versions?.node;
  const base = node ? __dirname : (globalThis.document?.currentScript?.src || location.href);
  const locate = name => node ? require("node:path").join(base, name) : new URL(name, base).href;
  const WorkerClass = node ? require("node:worker_threads").Worker : Worker;
  const on = (worker, type, fn) => node
    ? worker.on(type, fn)
    : worker.addEventListener(type, event => fn(type === "message" ? event.data : event));

  function start(options, mode) {
    return new Promise((resolve, reject) => {
      const file = options.locateFile || locate;
      const worker = new WorkerClass(file("royal100.worker.js"));
      const listeners = new Set();
      let live = true, ready = false;
      const stop = () => {
        live = false;
        listeners.clear();
        return worker.terminate();
      };
      const timeout = setTimeout(() => fail(Error("Engine initialization timed out")), 5000);
      function fail(error) {
        if (!live) return;
        clearTimeout(timeout);
        if (ready) for (const listener of listeners) listener("error worker");
        Promise.resolve(stop()).then(() => reject(error));
      }
      on(worker, "error", fail);
      on(worker, "message", message => {
        if (!live) return;
        if (typeof message === "string") {
          for (const listener of listeners) listener(message);
        } else if (message.error) {
          fail(Error(message.error));
        } else if (message.ready) {
          clearTimeout(timeout);
          ready = true;
          resolve({
            mode, maxThreads: message.maxThreads,
            addMessageListener: fn => listeners.add(fn),
            removeMessageListener: fn => listeners.delete(fn),
            postMessage: command => { if (live) worker.postMessage(command); },
            terminate: stop,
          });
        }
      });
      worker.postMessage({
        mode, threads: options.threads || 1,
        path: file(mode === "threaded" ? "royal100.threaded.wasm" : "royal100.wasm"),
      });
    });
  }
  return async (options = {}) => {
    const mode = options.mode || "auto";
    if (mode !== "auto" && mode !== "threaded" && mode !== "single") throw Error("Invalid WASM mode");
    const shared = typeof SharedArrayBuffer === "function" && typeof Atomics === "object" &&
      (node || globalThis.crossOriginIsolated);
    if (mode === "threaded" || (mode === "auto" && shared && options.threads !== 1)) {
      try { return await start(options, "threaded"); }
      catch (error) { if (mode === "threaded") throw error; }
    }
    return start(options, "single");
  };
})();
if (typeof module === "object") module.exports = Royal100;
else globalThis.Royal100 = Royal100;
