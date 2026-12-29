# Threaded WebAssembly baseline

Run from the repository root with the UI dependencies installed, stable Rust
with `wasm32-wasip1-threads`, Emscripten, GNU Make and Chromium:

```sh
source ~/src/emsdk/emsdk_env.sh
make -C bench/wasm -j2
```

Set `CHROMIUM` to override `/usr/bin/chromium`. The runner prints median times
and saves the individual samples and checksums to `out/results.json`.

Each sample evolves 128 independent [Rule 30](https://en.wikipedia.org/wiki/Rule_30)
rings of 128 cells for 1,048,576 generations each. The inner loop uses 128-bit
rotations, Boolean operations and population counts. Both implementations split
the same rings across persistent threads, including the calling worker.

The timer covers worker wakeup, computation, summation and synchronization.
Module loading and thread creation happen before timing. Each configuration
gets two warm-ups and ten measured runs. C++ and Rust run sequentially with
alternating order. The runner checks the total live-cell count for each seed
across both languages and all thread counts.

## Baseline, 2026-12-29

Ryzen 7 7700, Linux, headless Chromium 159.0.8154.112, Emscripten 7.0.3
with pthreads and stable Rust 1.101.0 with WASI threads. Both builds use
optimization level 3 and LTO. Emscripten reported Binaryen 134 instead of
its expected 133; both modules passed `wasm-tools validate`.

Medians pool three browser launches (30 measured samples per entry).
All 240 timed results agreed for their respective seeds.

| Threads | C++ median | Rust median | Rust throughput vs C++ |
| ---: | ---: | ---: | ---: |
| 1 | 180.65 ms | 202.94 ms | 89.0% |
| 2 | 89.81 ms | 101.33 ms | 88.6% |
| 4 | 45.62 ms | 50.44 ms | 90.5% |
| 8 | 23.43 ms | 25.27 ms | 92.7% |

At eight threads, individual launch medians varied from 23.26 to 26.76 ms
for C++ and 25.24 to 27.00 ms for Rust. Both scale well on independent
arithmetic. Real search also involves branching,
shared histories, larger working sets and uneven workloads. Measure those
separately before drawing conclusions about engine speed or strength.
