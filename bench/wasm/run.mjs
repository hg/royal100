import {readFileSync, writeFileSync} from "node:fs";
import {createServer} from "node:http";
import {createRequire} from "node:module";
import {cpus} from "node:os";

const requireUI = createRequire(new URL("../../chess-ui/package.json", import.meta.url));
const {chromium} = requireUI("@playwright/test");
const files = new Map([
  ["/", '<!doctype html><link rel="icon" href="data:,">'],
  ["/worker.js", readFileSync("worker.js")],
]);
for (const name of ["cpp.js", "cpp.wasm", "rust.wasm"]) files.set("/" + name, readFileSync("out/" + name));
const server = createServer(({url}, res) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Content-Type", url.endsWith(".wasm") ? "application/wasm" : url === "/" ? "text/html" : "text/javascript");
  res.writeHead(files.has(url) ? 200 : 404);
  res.end(files.get(url));
});

async function measure({steps, rounds, counts}) {
  if (!crossOriginIsolated) throw Error("Shared memory unavailable");
  const expected = new Map();
  const results = [];
  function send(worker, message) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Worker timed out")), 15000);
      worker.onerror = e => {
        clearTimeout(timer);
        reject(Error(e.message));
      };
      worker.onmessage = ({data}) => {
        clearTimeout(timer);
        if (data.error) reject(Error(data.error));
        else resolve(data);
      };
      worker.postMessage(message);
    });
  }
  for (const threads of counts) {
    console.log(`Running with ${threads} thread(s)`);
    const pool = {cpp: new Worker("worker.js"), rust: new Worker("worker.js")};
    try {
      for (const [lang, worker] of Object.entries(pool)) await send(worker, {lang, threads});
      for (let round = -2; round < rounds; round++) {
        const first = 1001 + round * 128;
        for (const lang of round % 2 ? ["rust", "cpp"] : ["cpp", "rust"]) {
          const {sum, ms} = await send(pool[lang], {first, steps});
          if (!expected.has(first)) expected.set(first, sum);
          if (!Number.isSafeInteger(sum) || sum <= 0 || sum !== expected.get(first))
            throw Error(`Bad result: ${lang} ${threads} threads, ${first}: ${sum} vs ${expected.get(first)}`);
          if (round >= 0) results.push({threads, round, lang, sum, ms});
        }
      }
    } finally {
      for (const worker of Object.values(pool)) worker.terminate();
    }
  }
  return results;
}

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({executablePath: process.env.CHROMIUM || "/usr/bin/chromium"});
  const page = await browser.newPage();
  page.on("console", msg => console.log(msg.text()));
  page.on("pageerror", console.error);
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const config = {
    cpu: cpus()[0].model, chromium: browser.version(),
    steps: 2 ** 20, rounds: 10, counts: [1, 2, 4, 8],
  };
  console.log(config);
  const results = await page.evaluate(measure, config);
  writeFileSync("out/results.json", JSON.stringify({...config, results}, null, 2));
  console.log("All totals match. Median wall times and relative throughput:");
  console.table(config.counts.map(threads => {
    function median(lang) {
      const times = results.filter(r => r.lang === lang && r.threads === threads)
        .map(r => r.ms).sort((a, b) => a - b);
      const middle = Math.floor(times.length / 2);
      return times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
    }
    const cpp = median("cpp"), rust = median("rust");
    return {threads, "C++ ms": cpp.toFixed(2), "Rust ms": rust.toFixed(2), "Rust/C++": (cpp / rust).toFixed(3)};
  }));
} finally {
  await browser?.close();
  server.close();
}
