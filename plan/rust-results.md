# Royal Chess 100 migration measurements

## Reference and fixtures

Reference: `afb972828eebe399f8d187b5c78337160f84ea77`, built on Linux x86-64
(Ryzen 7 7700, 8 cores / 16 logical CPUs). GCC 16.2.1, Emscripten 7.0.3,
stable Rust 1.101.0, Node 26.15.1 and Chromium 159. The optimized reference
executables and JS/WASM pair were saved outside the checkout before the port.

| C++ target | Release flags | Original Node black-box suite |
| --- | --- | --- |
| Linux native | `-O3 -DNDEBUG -march=native -mtune=native -mno-avx512f` | 51 passed, 2 WASM-only skipped |
| Linux AVX2 | `-O3 -DNDEBUG -march=x86-64 -mtune=generic -mavx2` | 51 passed, 2 WASM-only skipped |
| WASM | `-O3 -flto`, pthreads | 53 passed |

`bench/positions.mjs` freezes the seven-field roots, replay prefixes and
mate checks. `chess-ui/test/data/worker-afb9728.json` contains four worker
snapshots for the upgrade rehearsal. Run comparisons with the saved binaries,
e.g. `node bench/differential.mjs "$CPP/royal100" engine/royal100`. Seed
100960 produced 2,899 matching transitions, including the starting snapshots,
invalid actions and full replays. Legal actions and checkers are compared as sets.

## Implementation checks

The candidate passed the native black-box suite and the unchanged native
`rules.mjs` and `search.mjs` fixtures. Search tracing found that the reference
uses a seven-bit destination in move history rows spaced 10,000 slots apart.
Rust preserves the overlapping indices in one bounds-checked, padded buffer.
It also delays quiet scoring until captures and refutations have been searched.
The depth-12 queen shuffle and depth-eight mating nets use the original assertions.

Two consecutive `make rules` builds with `BUILD_ID=stage-a` and `stage-b`
returned the respective IDs in their `--rules` handshakes. Browser tests
exercised startup failure, automatic fallback and continued play after a
failed resize. Acceptance of the release and playing strength is pending.
