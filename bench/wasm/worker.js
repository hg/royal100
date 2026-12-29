// Both runtimes can block at a barrier, so run each in its own worker.
function rustInstance(module, memory) {
  let nextId = 2;
  return new WebAssembly.Instance(module, {
    env: {memory},
    wasi: {
      "thread-spawn"(arg) {
        const id = nextId++;
        const helper = new Worker("worker.js");
        helper.onmessage = ({data}) => postMessage(data);
        helper.postMessage({module, memory, id, arg});
        return id;
      },
    },
    // Only the Preview 1 imports used by this benchmark.
    wasi_snapshot_preview1: {
      environ_get() { return 0; },
      environ_sizes_get(count, size) {
        const view = new DataView(memory.buffer);
        view.setUint32(count, 0, true);
        view.setUint32(size, 0, true);
        return 0;
      },
      clock_time_get(id, precision, out) {
        const ms = id === 0 ? Date.now() : performance.timeOrigin + performance.now();
        new DataView(memory.buffer).setBigUint64(out, BigInt(Math.floor(ms * 1e6)), true);
        return 0;
      },
      sched_yield() { return 0; },
      fd_write(fd, iov, count, written) {
        const view = new DataView(memory.buffer);
        let bytes = 0;
        let text = "";
        for (let i = 0; i < count; i++, iov += 8) {
          const pos = view.getUint32(iov, true), len = view.getUint32(iov + 4, true);
          text += new TextDecoder().decode(new Uint8Array(memory.buffer, pos, len).slice());
          bytes += len;
        }
        view.setUint32(written, bytes, true);
        console.error(text);
        return 0;
      },
      proc_exit(code) { throw Error(`WASI exit: ${code}`); },
    },
  }).exports;
}

self.onmessage = async ({data}) => {
  try {
    if (data.id) {
      rustInstance(data.module, data.memory).wasi_thread_start(data.id, data.arg);
      return;
    }

    let sample;
    if (data.lang === "cpp") {
      importScripts("cpp.js");
      const cpp = await makeCpp({
        mainScriptUrlOrBlob: new URL("cpp.js", location.href).href,
        poolSize: data.threads - 1,
      });
      cpp._setup(data.threads);
      sample = cpp._sample;
    } else {
      const module = await WebAssembly.compileStreaming(fetch("rust.wasm"));
      // WASI libc grows imported memory to allocate helper stacks.
      const memory = new WebAssembly.Memory({initial: 32, maximum: 1024, shared: true});
      const rust = rustInstance(module, memory);
      rust._initialize();
      rust.setup(data.threads);
      sample = rust.sample;
    }

    self.onmessage = ({data: {first, steps}}) => {
      const start = performance.now();
      const sum = sample(first, steps);
      postMessage({sum, ms: performance.now() - start});
    };
    postMessage({ready: true});
  } catch (error) {
    postMessage({error: error.stack});
  }
};
