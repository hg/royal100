import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

export function loadWasm(script) {
  const factory = require(script);
  return factory();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Start buffering commands before the module and its pthreads are ready.
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const commands = input[Symbol.asyncIterator]();
  let engine;
  try {
    engine = await loadWasm(process.argv[2]);
    engine.addMessageListener(line => process.stdout.write(`${line}\n`));
    for await (const command of commands) engine.postMessage(command);
  } finally {
    input.close();
    engine?.terminate();
  }
}
