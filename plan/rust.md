# Port Royal Chess 100 to Rust

Replace the whole Stockfish-derived engine: move generation, rules, evaluation,
endgame tables, search, time management and both command interfaces. Keep one
Rust implementation for online adjudication, offline games, analysis, replay and
self-play. Preserve existing games, wire formats and gameplay settings.

At completion `engine/` contains the Rust project and active engine tests.
`engine-cpp/` holds the historical C++ sources, build files, notices and C++ tests.
No build, test, game, CI job or deployment needs that directory. Use separately
saved C++ binaries for explicit comparisons during the migration. There is no
runtime switch back to C++.

## Deliverables

Support and test Linux and WebAssembly only. Accept trivial portability fixes
elsewhere without adding platform-specific work or test jobs. Use the latest
stable Rust toolchain, commit `Cargo.lock`, build with `--locked` and record the
compiler version in CI and benchmark reports.

Keep a thin Makefile over Cargo so callers have predictable targets and paths:

| Target in `engine/` | Output and requirements |
| --- | --- |
| `make worker` | `engine/royal100`: multithreaded Linux release, `-C target-cpu=native`, tuned for the build machine. Default build ID `local`. |
| `make rules` | Same complete engine for Linux x86-64, generic CPU plus `-C target-feature=+avx2`. Package as `dist/bin/rules` for `chess`. No host-specific extensions. |
| `make build ARCH=wasm` | One browser/Node bundle: `royal100.js`, worker code, `royal100.threaded.wasm` and the independent `royal100.wasm` fallback. Load only the selected module. |

Keep CPU flags, target directories and outputs separate. Pass `BUILD_ID` through
to Rust at compile time and verify a changed ID rebuilds the worker. Support
`NATIVE_EXE` for staging. Keep the desktop deployment's `ROYAL100_STATIC=1`
contract, e.g. with the stable Linux musl target; check the resulting binary's
linkage and run it on the server. Keep release optimizations target-specific.

### Toolchain decision: stable for all builds

Use the latest stable Rust with precompiled target libraries. No nightly,
`-Zbuild-std`, `RUSTC_BOOTSTRAP` or local toolchain replacement is needed.
The existing Arch `rust` and `rust-wasm` packages provide both WASM targets.
In CI, add both targets to stable with `rustup target add wasm32-unknown-unknown wasm32-wasip1-threads`.

| Make target | Rust target | Runtime |
| --- | --- | --- |
| `wasm-single` | `wasm32-unknown-unknown` | One search thread, no shared memory. Can be built and run alone. |
| `wasm-threaded` | `wasm32-wasip1-threads` | Rust `std::thread` with shared WASM memory and a JS host for WASI Preview 1 and thread spawning. |

**Verified 2026-12-29:** Rust 1.101.0 matched the [stable release manifest](https://static.rust-lang.org/dist/channel-rust-stable.toml).
An optimized `cdylib` built with `--target wasm32-wasip1-threads` and
`-C link-arg=--max-memory=2147483648` passed a standalone probe in Chromium
159 and Node 26.15.1. The same root worker ran 1 → 4 → 1 → 3 threads. Each
thread allocated memory and advanced its own shared counter before the host
signalled stop. All helpers joined and their workers were terminated. This
verified the toolchain and host mechanism. The full engine checks and
timings are in [the migration report](rust-results.md).

The [threaded target](https://doc.rust-lang.org/stable/rustc/platform-support/wasm32-wasip1-threads.html)
ships on stable, but its WASI threads interface is experimental. Keep the host
adapter isolated and test it on each stable update. Forcing `+atomics` on
`wasm32-unknown-unknown` produced an unstable-feature warning and a shared-memory
link failure with its distributed `std`. Use that target only for single-thread WASM.

## Implementation sequence

Checked items record completed work on `rust-migration`. See
[the migration report](rust-results.md) for evidence and remaining release checks.

### 1. Capture the C++ baseline and prototype WASM

- [x] Record the pre-port commit, flags, hardware, tool versions and baseline test
  results. Build and save optimized C++ native, AVX2 and browser artifacts outside
  the source tree. Capture validated opening, middlegame, tactical, coronation
  and endgame fixtures, including replay prefixes, clocks and cold/warm table
  state. Avoid the legacy default `bench` corpus: rejected FENs can silently
  reuse the previous position.
- [x] Develop in `engine-rust/` on a migration branch. Keep the current release
  build working until the final directory swap. Run the existing black-box tests
  against candidate paths with `ROYAL100_ENGINE` and `ROYAL100_WASM`. For
  clients hardcoded to `engine/royal100`, use an isolated checkout with the
  candidate installed there. Verify the executable before collecting results.
- [x] Start with one Cargo package: a shared library, a thin Linux binary and a
  WASM `cdylib` with a small JS adapter. Prefer safe Rust, standard collections,
  threads and atomics. Use `serde`/`serde_json` for the wire format. Require a
  concrete maintenance benefit, active support, broad use and compatible licensing
  for additional crates, including WASM bindings. Keep JS and JSON out of the
  search loop.
- [x] Prototype a long interruptible search on stable `wasm32-unknown-unknown`
  before settling on the search stack design. Run bounded, resumable work slices
  and yield to the JS event loop between them, including during table construction.
  Use a monotonic host clock. Prove `go infinite` → `isready` → `stop` and
  `ponder` → `ponderhit` work mid-iteration with exactly one final reply.
  A synchronous search can starve the command queue even inside a Web Worker.
- [x] Add a repeatable host test covering the thread sequence above. Keep a responsive
  command dispatcher and run blocking Rust code on a dedicated worker. Give each
  engine its own shared `WebAssembly.Memory`. Call `_initialize` once on the
  root. Implement `wasi.thread-spawn` by assigning a thread ID and starting a
  Web Worker or Node `worker_threads` worker with the same compiled module and
  memory; call `wasi_thread_start(id, arg)` in each helper. Supply the imported
  Preview 1 functions, including a monotonic clock. Test failure to start a
  helper, cancellation, joins and teardown without blocking the browser UI.
- [x] Exercise the threaded prototype with realistic stacks, pawn caches and
   shared tables.
- [x] Measure peak linear memory during pool growth, deep search
  and cold table construction with the ported engine.

### 2. Port positions, moves and adjudication

- [x] Implement typed squares, colours, pieces, moves and actions; masked `u128`
  bitboards for 100 squares; attack tables, sliders, pins and check evasions.
  Test file boundaries, square colours and occupied prince/princess paths in
  both move generation and reverse attack detection.
- [x] Validate and round-trip seven-field FEN, including coronation rights after
  castling, `55` for an empty rank and the previous pawn push for en passant.
  Preserve rank `10` in engine commands and `:` in Chessground and save records.
  Cover long pawn advances, multiple en passant targets, promotions and Royal
  960 castling. Keep king-to-rook action tokens distinct from legacy king-to-`c`
  or `h` notation.
- [x] Implement make/unmake with owned history, incremental position, pawn and
  material keys, piece-square scores and reversible state. Check each against
  fresh reconstruction and exact undo. Compare fast legal-move existence with
  full generation. Match all frozen perft counts; perft counts board moves only.
- [x] Implement mandatory king capture, prince succession, pending coronation
  and terminal precedence. Restore pending state from `{before,capture}`.
  `accept`/`decline` consume a right and an action while keeping the same side,
  ply, halfmove count and search perspective. Test mate on halfmove 100, bare
  kings and search-only repetition handling. Preserve legacy save recovery.
- [x] Differentially replay fixed-seed standard and Royal 960 games through both
  engines. Compare snapshots, legal sets, checkers, records, results and rejected
  actions after every step. Save minimized disagreements as Rust regressions.

### 3. Implement the protocols and run real clients

- [x] Share one rules codec between native `--rules` (flushed newline-delimited
  JSON) and UCI/WASM `rules <json>` (`rules: ` replies). Match the initial
  `{"protocol":1,"buildId":"local","ready":true}` worker handshake with the
  appropriate build ID. Preserve IDs, limits, nulls, empty arrays, error codes
  and failing action indexes. Keep diagnostics off worker stdout.
- [x] Implement `inspect`, `apply`, `verify` and `replay`, including the initial
  snapshot and one per action. For UCI, stage a single replay per instance;
  only `install` with the matching `verified` ID consumes it and changes the
  search root and history. Test replacement, failed replay and stale IDs.
- [x] Port the UCI command loop, options, transactional `position`, `fen`,
  `checkers`, `valid_moves`, `go perft`, diagnostics and shutdown. Run rules
   and perft suites and native browser fixtures.
- [x] Run Go worker integration before accepting the replacement.

### 4. Port evaluation, search and endgame tables

- [x] Start with deterministic single-thread search. Port piece-square and pawn
   evaluation, activity, specialized endings and halfmove scaling.
- [x] Compare static scores on known positions. Preserve integer rounding and explicit wrapping
  where required. Keep pawn-cache entries dependent only on pawn locations.
- [x] Port iterative deepening, move ordering, history, static exchange evaluation,
  pruning, reductions, quiescence and principal variations (PVs). Preserve legal
  quiet evasions, same-ply choices, mate distances and search history resets.
  Translate `tests/pv.cpp` into a Rust capacity/boundary test. Defer retuning
  and new algorithms; this fork has no active search transposition table.
- [x] Reproduce the exact three-piece, pawn, paired-minor and rook-versus-knight
  tables, trade probes and eligibility rules. Distinguish mate from a winning
  clock reset. Budget construction, resume interrupted builds and expose only
  completed tables to search. Check both colours against legal successors.
- [x] Support depth (including zero), nodes, mate, clocks, increments, movetime,
  `searchmoves`, MultiPV, ponder and infinite search. Preserve replayable PVs,
  `bestmove`, `bestchoice … reply …`, terminal scores, `info string completed`
  counters and the tablebase-draw marker used by self-play.
- [x] Share parallel search between Linux and threaded WASM. Use per-thread
  roots, stacks and pawn caches, shared atomic histories and cancellation,
  and safe idle resizing and shutdown.
  Keep input responsive. Preserve main-thread selection for fixed depth and
   helper selection for eligible timed searches.
- [x] Stress repeated start/stop,
  immediate cancellation, thread changes, memory use and deep search.
- [x] Bound the threaded WASM pool by its 2 GiB linear-memory limit. Advertise
  and enforce a `Threads` maximum that satisfies
  `shared peak + threads × per-thread peak + headroom ≤ 2 GiB`.
  Count the main search thread, stacks, caches,
  retained tables, construction scratch space and temporary resize allocations.
  Document the measured sizes and allocator headroom. Clamp requests before
  allocating, including those derived from `navigator.hardwareConcurrency`.
  Use fallible allocation for large buffers. If idle growth fails, release
  partial allocations and helpers and keep the previous pool usable.

### 5. Switch every consumer together

- [x] Move the tracked C++ tree to `engine-cpp/`, promote `engine-rust/` to
  `engine/` and keep `engine/tests/blackbox/` as the single active JS suite.
  Remove stale generated artifacts and check public symlinks. Carry forward
  Stockfish attribution and GPL-3.0-or-later notices. Update README, component
  instructions, engine notes, build examples and ignore rules.
- [x] Keep the browser `Royal100()` factory and Node `require()` loader, ordered
  messages, listener removal, independent instances and termination. Update
  `chess-ui/public/engine/offline.js`, `src/royal100.d.ts`, `src/game/engine.ts`
  and `src/utils/wasm.ts` in the UI. Gate offline play on WASM and Worker support;
  prefer threaded WASM for uncapped play when cross-origin isolation and shared
  memory are available. Fall back to single-thread WASM when unavailable or if
  threaded initialization fails, including initial pool allocation or helper
  startup. Terminate the failed instance before retrying. Keep online pages free of
  engine downloads. Preserve offline human/computer play, saved games, clocks,
  undo, promotion, coronation, timeout recovery and worker replacement.
- [x] Advertise and enforce one search thread in single-thread WASM, safely
  handling larger legacy requests. Make browser and Node tests assert the
  actual build's capabilities. Exercise startup ordering and cancellation in
  both modes, real pool resizing in threaded mode, and offline play without
   `SharedArrayBuffer`.
- [x] Simulate 128 logical CPUs, requests just above the cap,
  and allocation and helper failures at startup and during idle growth. Check
  the actual thread count, worker cleanup and a subsequent legal search.
   Keep fixed-depth games single-threaded.
- [x] Verify
  `chess-ui/scripts/self-play.mjs`, its engine override and loop detection.
- [x] Verify Go's default worker path, pool startup, timeouts, replacement,
  mismatch rejection and recovery of stored games, including pending decisions.
  Test with snapshots saved by C++ before the swap. Preserve the schema and
  service paths: `bin/royal100` is Go; `bin/rules` is the Rust AVX2 executable.
- [x] Update `deploy/package.sh`, `deploy/chess.sh` and `.github/workflows/deploy.yml`
  to use stable Rust and both WASM targets, package matching build IDs,
  and stage the complete bundle via `make -C engine install-wasm` before the UI
  build. Replace the Emscripten steps. Keep all build inputs in the desktop
  script's Git archive.
  Preserve checksums, compression, Caddy isolation headers, readiness checks
  and rollback. Run CI verification before publishing.

## Acceptance

- [x] Implement the paired match runner and test the split-turn clock boundaries.
- [x] Run the clean checkout and packaged release checks below.
- [x] Freeze the four live throughput positions and add interleaved Linux,
  Node and Chromium comparisons. Keep the five-piece coronation as a replay fixture.
- [x] Measure interleaved throughput, rules latency and endgames.
- [x] Add restartable journals for long matches and smoke-test both thread
  configurations with standard and Royal 960 openings.
- [x] Verify completed journals independently against a rules worker,
  including split turns, time losses and paired confidence intervals.
- [x] Recheck the optimized engine from a fresh checkout and on `chess`.
  Stress two-CPU WASM scheduling with 16 search threads and 2,070 stops.
- [x] Run the agreed exploratory strength trials (10 pairs per configuration)
  and evaluate the confidence intervals. Both workers verified all 40 games.
  See [scores and journals](rust-results.md#playing-strength). The 400-pair
  release trial remains deferred.
- [x] Verify the static package on `chess` with `--check`.

### Correctness and release checks

Use Rust's built-in `#[test]`, unit, integration and doc tests. Cover each stage
above, including malformed input, seeded make/undo sequences, fake-clock limits
and real subprocess protocols. Require all suites below to pass. Keep existing
black-box expectations for rules, tactics and solved endings; investigate
differences before changing fixtures.

Run from a clean Linux checkout with `engine-cpp/` excluded and no old binaries. Install
the UI dependencies, Chromium, Go/SQLite build prerequisites and Caddy. Use
full Git history for the release rehearsal's historical schema.

```sh
set -eu
cd engine
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo test --locked --release
make worker
make build ARCH=wasm
cd ..

node --test engine/tests/blackbox/*.test.mjs
for mode in single threaded; do
  ROYAL100_WASM_MODE="$mode" ROYAL100_WASM=engine/royal100.js node --test engine/tests/blackbox/*.test.mjs
done
node chess-ui/browser/rules.mjs
node chess-ui/browser/search.mjs
go -C server test -count=1 ./...

bash deploy/package.sh "$(git rev-parse HEAD)"
ROYAL100_ENGINE=dist/bin/rules ROYAL100_BUILD_ID="$(git rev-parse HEAD)" \
  node --test engine/tests/blackbox/*.test.mjs
make -C engine install-wasm
pnpm --dir chess-ui test
pnpm --dir chess-ui build
for mode in single threaded; do
  ROYAL100_WASM_MODE="$mode" pnpm --dir chess-ui exec playwright test
  ROYAL100_WASM_MODE="$mode" BENCH=1 pnpm --dir chess-ui exec playwright test browser/benchmark.spec.mjs
done
REHEARSE=1 pnpm --dir chess-ui exec playwright test browser/release.spec.mjs
```

`deploy/verify.sh` automates the correctness suites and packaged rehearsal.
`install-wasm` stages the full bundle into `chess-ui/public/engine/`.
Both test harnesses accept `ROYAL100_WASM_MODE`. Forced mode must verify
which module ran and fail on silent fallback. Test automatic selection and
fallback separately. Run AVX2 tests on a capable host. Ensure Go's real-worker
tests ran; they can skip when the binary is absent. Smoke-test native self-play with
`node chess-ui/scripts/self-play.mjs --depth 2 --jobs 1 --iterations 1`. Finally,
with access to `chess`, run `./deploy/chess.sh --check` to verify the exact
static package and worker handshake on a temporary database without publishing.

### Speed and playing strength

Proposed thresholds below make “comparable” measurable. Agree on them and
freeze the corpus, sample sizes and time controls before the comparison.

Interleave reference and Rust release runs on the same host with identical CPU
targets, positions, time limits and actual thread counts. Compare native and
AVX2 separately; compare browser builds at one thread and at matching higher
counts where available.

- **Search speed:** freeze a throughput corpus of live roots with at least six
  pieces, outside the reference engine's solved and trade-table preparation
  paths. Use `go movetime 1000` and the final `info string completed` node and
  millisecond counters. Run one warm-up and seven measured searches per position
  per engine. Update `chess-ui/browser/benchmark.spec.mjs` to run eight rounds,
  discard the first and take the middle of seven sorted samples. Target at least
  80% of C++ nodes/second, using the geometric mean of the per-position ratios
  of Rust to C++ median throughput.
- **Endgames:** exclude solved roots and table construction from search throughput.
  Measure wall time to a verified answer separately for a fresh instance and
  for repeated probes with completed tables. Record interrupted builds and time
  to completion across resumes. Also report perft, fixed-depth wall time,
  completed depth, time overruns, startup and peak memory. Investigate outliers.
- **Rules latency:** for each of `inspect` and `apply`, run 100 warm-up requests
  then 1,000 measured requests per engine and transport. Use the same seeded
  sequence of valid inputs on persistent workers, one request outstanding at a
  time. Measure monotonic host time from send to receipt of the matching reply.
  Target at most 1.25× C++ p95 (950th sorted sample) for each operation and
  transport separately.
- **Strength:** add a two-engine match runner accepting explicit executable
  paths. The current fixed-depth self-play loop detector cannot measure this.
  Use a seeded mix of standard opening prefixes and Royal 960 starts, play
  each twice with colours reversed, and supply identical histories, time
  controls, thread counts and cache policy. Run separate one-thread and
  multithreaded native matches without CPU contention. Verify every action and
  result. Fail the run on illegal moves, crashes or protocol disagreement.
- **Match clock:** give each turn 250 ms. Use the runner's monotonic clock from
  sending `go movetime 250` through receipt of the complete final reply. Exclude
  harness replay, installation and adjudication. After a coronation choice,
  check for a terminal result, then use the supplied legal reply if present.
  Otherwise search with the remaining whole milliseconds and sum both search
  durations. If less than 1 ms remains, use the UI's legal-move fallback.
  Allow 25 ms of grace once per turn; never add it to `movetime`. Above 275 ms
  total, record a loss on time, stop any active search and discard late replies.
  A worker still unresponsive 5 s after `stop` fails the run.
  Report elapsed times, overruns above 250 ms and forfeits by engine. Test the
  boundaries and split coronation turns with a fake clock.
- **Decision:** use 10 opening pairs per configuration for this exploratory
  comparison. The proposed 400-pair release trial is deferred.
  Report wins/draws/losses, score `(wins + draws / 2) / games` and a 95%
  confidence interval resampling whole opening pairs. Target a lower bound
  of 45% or better per configuration. Treat an interval crossing that floor
  as inconclusive. Keep seeds, logs and replayable failures. Compare threaded
  browser play at equal thread counts and report single-thread fallback
  performance separately.

Finish with a reproducible results report covering all three artifacts, test
results, performance, match scores, toolchain choice and deployment rehearsal.
Resolve regressions before switching production.
