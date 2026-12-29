// One dispatcher per engine. A helper instantiates the same compiled reactor
// over the dispatcher's memory, then runs precisely one Rust thread.
const node = typeof process === "object" && !!process.versions?.node;
const port = node ? require("node:worker_threads").parentPort : self;
const WorkerClass = node ? require("node:worker_threads").Worker : Worker;
const script = node ? __filename : self.location.href;
const send = value => port.postMessage(value);
const decode = new TextDecoder();
const encode = new TextEncoder();
let moduleCode, memory, api, nextId = 1;
const helpers = new Set();
const view = () => new DataView(memory.buffer);
// TextDecoder in browsers requires a non-shared view.
const string = (ptr, length) => decode.decode(new Uint8Array(memory.buffer, ptr, length).slice());
const fail = error => send({ error: String(error?.stack || error) });

function spawn(arg) {
  const id = ++nextId;
  let helper;
  try {
    const status = new Int32Array(new SharedArrayBuffer(4));
    helper = new WorkerClass(script);
    const done = message => {
      helpers.delete(helper);
      helper.terminate();
      if (message?.error) fail(message.error);
    };
    if (node) {
      helper.on("error", fail);
      helper.on("message", done);
    } else {
      helper.onerror = fail;
      helper.onmessage = ({data}) => done(data);
    }
    helpers.add(helper);
    helper.postMessage({id, arg, moduleCode, memory, status});
    // The synchronous WASI ABI needs a definitive success/failure result.
    // Only the dedicated worker waits, never the browser's main thread.
    Atomics.wait(status, 0, 0, 2000);
    if (Atomics.load(status, 0) === 1) return id;
  } catch { /* Report EAGAIN to Rust; the old pool remains valid. */ }
  helpers.delete(helper);
  helper?.terminate();
  return -6;
}

function instantiate() {
  return new WebAssembly.Instance(moduleCode, {
    env: { memory },
    royal: { milliseconds: () => performance.now(), output: (p,n) => send(string(p,n)) },
    wasi: { "thread-spawn": spawn },
    wasi_snapshot_preview1: {
      environ_sizes_get(count, size) {
        view().setUint32(count,0,true); view().setUint32(size,0,true);
        return 0;
      },
      environ_get: () => 0,
      sched_yield: () => 0,
      clock_time_get(id, precision, result) {
        const ms = id === 0 ? Date.now() : performance.timeOrigin + performance.now();
        view().setBigUint64(result, BigInt(Math.floor(ms*1e6)), true);
        return 0;
      },
      fd_write(fd, ptr, count, written) {
        const data = view();
        let bytes = 0, text = "";
        for (let i=0; i<count; ++i,ptr+=8) {
          const len = data.getUint32(ptr+4,true);
          text += string(data.getUint32(ptr,true),len);
          bytes += len;
        }
        console.error(text);
        data.setUint32(written,bytes,true);
        return 0;
      },
      proc_exit(code) { throw Error(`WASI exit ${code}`); },
    },
  }).exports;
}

let scheduled = false;
const channel = new MessageChannel();
function schedule() {
  if (!scheduled) {
    scheduled = true;
    channel.port2.postMessage(null);
  }
}
channel.port1.onmessage = () => {
  scheduled = false;
  try { if (api.tick()) schedule(); } catch (error) { fail(error); }
};

async function message(data) {
  if (typeof data === "string") {
    if (data === "memory") return send(`memory: ${memory.buffer.byteLength}`);
    for (const line of data.split(/\r?\n/)) {
      const bytes = encode.encode(line);
      const ptr = api.input(bytes.length);
      new Uint8Array(memory.buffer,ptr,bytes.length).set(bytes);
      if (api.dispatch()) schedule();
    }
  } else if (data.id) {
    ({moduleCode,memory}=data);
    try {
      api = instantiate();
      Atomics.store(data.status,0,1);
      Atomics.notify(data.status,0);
    } catch {
      Atomics.store(data.status,0,-1);
      Atomics.notify(data.status,0);
      return;
    }
    api.wasi_thread_start(data.id,data.arg);
    send({done:data.id});
  } else {
    const threaded = data.mode === "threaded";
    const bytes = node ? require("node:fs").readFileSync(data.path)
      : await (await fetch(data.path)).arrayBuffer();
    moduleCode = await WebAssembly.compile(bytes);
    if (threaded) memory = new WebAssembly.Memory({initial:64,maximum:32768,shared:true});
    api = instantiate();
    memory = api.memory;
    if (threaded) api._initialize();
    if (!api.initialize(Math.min(data.threads,api.max_threads()))) throw Error("Pool startup failed");
    send({ready:true,maxThreads:api.max_threads()});
  }
}
const receive = data => message(data).catch(fail);
if (node) port.on("message",receive);
else port.onmessage = ({data}) => receive(data);
