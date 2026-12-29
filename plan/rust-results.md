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

The real Go `TestWorkers` passed in an isolated copy with the Rust executable
at the default path. Six white-relative `eval` scores from the reference are
now assertions in `tests/protocol.rs`. The middlegame with the previous d-pawn
push exposed a missing queen penalty for a blocked path from d10 to f10;
including royal pieces of both colours restored 1.69 from 1.53.

## WASM memory and failure handling

Run `ROYAL100_WASM_MODE=threaded node bench/memory.mjs` and repeat with
`single`. Node 26.15.1 linear-memory high water marks (MiB, rounded):

| Module | Initial | After 70 immediate stops and resizes | Depth 10 | Cold BN after R | All nine tables, shrink and regrow |
| --- | ---: | ---: | ---: | ---: | ---: |
| Single | 5.75 | 5.88 | 6.63 | 56.75 | 158.69 |
| Threaded | 8.56 | 106.31 | 108.19 | 152.44 | 256.44 |

The 2,048 MiB maximum budgets 896 MiB shared, 16 × 24 MiB per search
thread (including the main thread) and 768 MiB for allocator fragmentation,
transient copies and growth. Shared storage includes 151,700,000 bytes for
cells, up to 18 × 32 MiB for paused frontier queues, one queue reallocation,
under 21 MiB of atomic histories and space for the host, replay and parser.
Each additional idle helper measured 6.5 MiB (4.5 MiB cache and 2 MiB
stack); the balance covers search frames, move lists, root copies and PVs.
Resizes retain existing helpers and allocate only the difference. The
numbers measure WASM pages, excluding the JS VM and OS worker overhead.

Chromium passed `browser/wasm.spec.mjs`, including 128 simulated logical
CPUs, a failed third helper and a real allocation failure with a 24 MiB
memory ceiling. Both failures cleaned up partial pools, fell back at startup
and left an existing two-thread pool able to search after failed growth.

## Consumer switch

`engine/` now builds Rust; `engine-cpp/` is archived. `deploy/verify.sh`
is the CI verification entry point. The desktop build uses stable GNU/Linux
`+crt-static` with `readelf` checks for both executables. The compiler may
warn that it drops the unused `cdylib` for this static binary target.
The Go timeout test stopped a real worker, checked the deadline and exercised
both the surviving worker and its replacement. Native self-play at depth 2
completed one game through the default path (182 plies) and one through
`--engine engine/rules` (111 plies). The UI loop-detector tests passed.

### Release rehearsal, 2026-12-29

Full-history sparse checkout at `1fa96f5`, excluding `/engine-cpp/`, no
previous binaries. `pnpm --dir chess-ui install --frozen-lockfile` then
`CHROMIUM=/usr/bin/chromium bash deploy/verify.sh` passed. `CARGO_HOME` was
an isolated directory sharing the registry cache to avoid local rustup
shims shadowing Arch's installed rustfmt and Clippy.

* Formatting, Clippy, debug and release: five unit tests, two integration
  tests and one doctest per profile. Two match clock tests passed.
* Native and packaged AVX2: 51 passed each, three WASM-only skips each.
  Both native client fixtures and all Go packages passed.
* Node single and threaded: 54 passed each. UI: 88 passed and production
  build succeeded. Chromium: 22 passed per mode; the benchmark and
  packaged rehearsal have separate opt-in invocations.
* Packaged Caddy upgrade: passed, including saved C++ snapshots, pending
  coronation, promotion, restart, mismatched worker refusal and offline play.
* `./deploy/chess.sh --check` verified static linkage, uploaded and verified
  checksums and obtained schema 1, zero replacements and the expected tree
  ID `c7cf139897522a6f8cba3c77c34ff651448998c1` from `chess` on port 18081.
  Temporary staging was removed; no production files were published.

### Throughput investigation

Initial short native probes were near 70% of reference NPS. Linux `perf`
identified piece activity, shelter and per-move king safety checks as
significant costs. The engine specializes activity by piece type, counts
bishop-colour pawns by mask, caches shelter separately by pawn key, king
square and castling rights, and skips exposure checks when a prince is
present and the king has no possible attacker even on an open board.
All four depth-10 searches retained their PVs, scores and node counts
against the pre-optimization Rust build. Differential replay still matched
2,899 transitions. A precomputed symmetry map also reduced the cost of
indexing four-piece endgames.

Reproduce with stable Rust 1.101.0, `make -C engine worker rules install-wasm`
and `CPP` pointing at the directory of saved executables:

```sh
node bench/compare.mjs "$CPP/royal100" engine/royal100
node bench/compare.mjs "$CPP/avx2/royal100" engine/rules
for mode in single threaded; do
  threads=1
  if [ "$mode" = threaded ]; then threads=2; fi
  ROYAL100_WASM_MODE="$mode" node bench/compare.mjs "$CPP/royal100.js" engine/royal100.js "$threads" rules
  ROYAL100_WASM_MODE="$mode" BENCH=1 ROYAL100_REFERENCE_WASM="$CPP" \
    pnpm --dir chess-ui exec playwright test browser/benchmark.spec.mjs
done
```

`bench/positions.mjs` freezes the four live roots. The coronation capture
leaves five pieces, so it is excluded. Each run alternates engine order,
discards the first round and uses the fourth sorted sample of seven. Rules
requests use seed 424242, one outstanding request and the 950th sorted
round trip of 1,000 after 100 warm-ups, checking every response.
