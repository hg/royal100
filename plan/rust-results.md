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
The same differential replay passed with the packaged AVX2 worker at `7bf0d99`.

## Implementation checks

The candidate passed the native black-box suite and the unchanged native
`rules.mjs` and `search.mjs` fixtures. Search tracing found that the reference
uses a seven-bit destination in move history rows spaced 10,000 slots apart.
Rust preserves the overlapping indices in one bounds-checked, padded buffer.
It also delays quiet scoring until captures and refutations have been searched.
The depth-12 queen shuffle and depth-eight mating nets use the original assertions.

Two consecutive `make rules` builds with `BUILD_ID=stage-a` and `stage-b`
returned the respective IDs in their `--rules` handshakes. Rebuilding
`make worker` twice at the same absolute `NATIVE_EXE` with `stage-1` and
`stage-2` also returned the new ID each time. Browser tests
exercised startup failure, automatic fallback and continued play after a
failed resize. Production publication remains separate from the rehearsal.

The real Go `TestWorkers` passed in an isolated copy with the Rust executable
at the default path. Six white-relative `eval` scores from the reference are
now assertions in `tests/protocol.rs`. The middlegame with the previous d-pawn
push exposed a missing queen penalty for a blocked path from d10 to f10;
including royal pieces of both colours restored 1.69 from 1.53.

## WASM memory and failure handling

Run `node bench/memory.mjs` to measure the shared-memory module. These
Node 26.15.1 high water marks (MiB, rounded) include the former single-thread module:

| Module | Initial | After 70 immediate stops and resizes | Depth 10 | Cold BN after R | All nine tables, shrink and regrow |
| --- | ---: | ---: | ---: | ---: | ---: |
| Single | 6.81 | 11.44 | 11.44 | 58.31 | 160.25 |
| Threaded | 29.00 | 140.75 | 141.38 | 186.44 | 290.31 |

The 2,048 MiB maximum budgets 896 MiB shared, 16 × 24 MiB per search
thread (including the main thread) and 768 MiB for allocator fragmentation,
transient copies and growth. Shared storage includes 151,700,000 bytes for
cells, up to 18 × 32 MiB for paused frontier queues, one queue reallocation,
under 21 MiB of atomic histories and space for the host, replay and parser.
Each additional idle helper measured 7.44 MiB (5.44 MiB caches and 2 MiB
stack); the balance covers search frames, move lists, root copies and PVs.
Resizes retain existing helpers and allocate only the difference. The
numbers measure WASM pages, excluding the JS VM and OS worker overhead.

Chromium passed `browser/wasm.spec.mjs`, including 128 simulated logical
CPUs, a failed third helper and a real allocation failure. Both failures
cleaned up partial pools, fell back at startup and left an existing
two-thread pool able to search after failed growth. The test originally
used a 47 MiB ceiling. With the smaller pawn cache below, a fresh pool
uses 34.75 MiB at three threads and 38.31 MiB at four. The test now caps
memory at 576 pages (36 MiB) to exercise the same failure.

Stress with two physical CPUs and 16 search threads exposed an intermittent
WASI `memory.fill` trap in `calloc` when a helper first allocated a
continuation row. The threaded module now reserves the 19.53 MiB history
up front, before any helper starts. A fresh set of `OnceLock`s per search
initializes used rows. Linux and single WASM retain lazy row allocation.
To reproduce the longer stress run, choose two available CPUs:

```sh
STRESS_CYCLES=50 taskset -c 5,6 node bench/memory.mjs
```

This completed all 2,070 immediate stops, including 50 additional shrink
and regrow cycles, depth 10 and all table builds. Peak linear memory was
291 MiB after the final regrowth.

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

Full-history sparse checkouts at `1fa96f5` and `7bf0d99`, excluding `/engine-cpp/`, no
previous binaries. `pnpm --dir chess-ui install --frozen-lockfile` then
`CHROMIUM=/usr/bin/chromium bash deploy/verify.sh` passed. `CARGO_HOME` was
an isolated directory sharing the registry cache to avoid local rustup
shims shadowing Arch's installed rustfmt and Clippy.

* Final run: formatting, Clippy, debug and release, six unit tests, two
  integration tests and one doctest per profile. Three match tests passed,
  covering the clock and journal restart.
* Native and packaged AVX2: 51 passed each, three WASM-only skips each.
  Both native client fixtures and all Go packages passed.
* Node single and threaded: 54 passed each. UI: 88 passed and production
  build succeeded. Chromium: 22 passed per mode; the benchmark and
  packaged rehearsal have separate opt-in invocations.
* Packaged Caddy upgrade: passed, including saved C++ snapshots, pending
  coronation, promotion, restart, mismatched worker refusal and offline play.
* `./deploy/chess.sh --check` verified static linkage, uploaded and verified
  checksums and obtained schema 1, zero replacements and the expected tree
  IDs `c7cf139897522a6f8cba3c77c34ff651448998c1` and
  `5b321c721db7ce3d9b1b89c52123bfebd58075e9` from `chess` on port 18081.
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
for threads in 1 2; do
  for check in rules endings; do
    node bench/compare.mjs "$CPP/royal100.js" engine/royal100.js "$threads" "$check"
  done
  BENCH_THREADS="$threads" BENCH=1 ROYAL100_REFERENCE_WASM="$CPP" \
    pnpm --dir chess-ui exec playwright test browser/benchmark.spec.mjs
done
```

`bench/positions.mjs` freezes the four live roots. The coronation capture
leaves five pieces, so it is excluded. Each run alternates engine order,
discards the first round and uses the fourth sorted sample of seven. Rules
requests use seed 424242, one outstanding request and the 950th sorted
round trip of 1,000 after 100 warm-ups, checking every response.

### Linux measurements

After specializing activity, native throughput reached 82.9% and AVX2
74.1%. Reusing untapered static evaluation scores in the per-thread evaluator
improved both. Each lookup checks the full position key and applies the
current halfmove scaling afterwards. Search results and bounds are never
stored. All four depth-11 searches matched the earlier Rust build's node
counts, scores and PVs. Results below use this updated evaluator.

One search thread per engine. Each target ran on its own pinned physical
core. Entries are C++ / Rust; throughput is in thousands of nodes/second.

| Target | Opening | Prefix | Middlegame | Repetition | Geometric mean Rust/C++ |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native | 1140 / 1070 | 1150 / 1090 | 1174 / 1154 | 1667 / 1350 | 91.7% |
| AVX2 | 1122 / 959 | 1127 / 986 | 1150 / 1047 | 1623 / 1258 | 85.2% |

Median completed depths in that order: C++ 16,15,14,17 for both targets;
Rust native 17,15,16,17 and AVX2 17,14,15,17. All counters reported
1,000 ms; maximum host round trips were 1,001.56 / 1,000.20 ms native and
1,001.43 / 1,000.18 ms AVX2. Depth-8 wall times (ms) were
5.22,17.82,7.78,8.72 / 2.81,8.06,4.93,12.28 native and
5.59,19.99,7.98,9.14 / 3.24,9.32,5.66,13.38 AVX2. The repetition
root remains the largest gap and yields different depth-8 moves.
Both perft 4 totals were 1,590,379; native took 19.49 / 9.47 ms,
AVX2 19.52 / 9.95 ms.

| Ending | Target | Cold ms | Median of seven warm probes, ms | Three 10 ms interruptions plus finish, ms |
| --- | --- | ---: | ---: | ---: |
| R, mate −18 | Native | 24.35 / 19.60 | 0.980 / 0.033 | 43.88 / 34.91 |
| R, mate −18 | AVX2 | 27.20 / 20.43 | 0.989 / 0.032 | 44.40 / 35.58 |
| BN, mate 32 | Native | 1832 / 2730 | 0.971 / 0.029 | 2147 / 3187 |
| BN, mate 32 | AVX2 | 1892 / 2806 | 0.995 / 0.029 | 2179 / 3177 |

The cold bishop-and-knight table remains slower despite faster symmetry
indexing. The verified answers match. These are individual cold samples,
including host scheduling, and should be repeated before tuning further.

### Native `perf` follow-up

On the same Ryzen 7 7700, the saved native C++ build and Rust at `5d32ea0`
were the references. `bench/compare.mjs` used one thread on one pinned
physical core, alternating engine order, with seven one-second samples per
root after warm-up. Throughput is in thousands of nodes/second.

| Build | Opening | Prefix | Middlegame | Repetition | Geometric mean vs C++ |
| --- | ---: | ---: | ---: | ---: | ---: |
| C++ (baseline run) | 1137 | 1154 | 1183 | 1673 | 100% |
| Rust at `5d32ea0` | 1073 | 1104 | 1164 | 1351 | 92.0% |
| C++ (follow-up run) | 1157 | 1168 | 1196 | 1694 | 100% |
| Rust with native tuning | 1175 | 1218 | 1289 | 1566 | 101.4% |

The follow-up used the ordinary `make worker` build. The build with
profiling symbols measured 101.7% in a separate run. At fixed depth 16,
all four Rust roots matched every iteration's nodes,
score, PV and final answer. Across three alternating runs, the geometric
mean of host-time speedups was 1.11×. The median `perf stat` counters for
the four searches together (including the benchmark driver) fell from
14.43 to 13.05 billion user cycles and 48.86 to 42.50 billion instructions.
The native black-box suite passed (51 passed, three WASM-only skips), as
did the 2,899-transition differential replay.

Flat `cycles:u` samples showed roughly 28% in Rust's `Search::step`
(including inlined search work), 26% in activity and static evaluation,
10% in the standalone slider routines and 6% in piece-square updates.
The changes use direction-indexed rays with an empty-blocker entry,
single-word bit scans, precomputed piece-square updates, and reuse of
computed position keys and king attacks during search. Compact entries
also let the native static evaluation cache double its slots for 256 KiB
more per worker. The repetition root had the largest throughput gap (8%):
`Search::step` accounted for about 36% of samples there, with board legality
and move generation also prominent. An LLVM PGO trial trained on independent
match positions regressed overall throughput.

The cold bishop-and-knight table spent 24% of its baseline samples in
`State::key` alone. Offsetting the already-canonical frontier index when
the primary piece stays put helped reduce the cold median from 2.62 s
to 2.03 s (C++: 1.78 s; three fresh processes each). All nine completed
Rust tables (151,700,000 bytes) matched the earlier build byte for byte. For
further cold-table work, look at locality of the random cell accesses in
predecessor expansion.

To repeat on Linux, point `CPP_NATIVE` at the saved native executable and
set `CPU` to an idle logical CPU:

```sh
make -C engine worker
taskset -c "$CPU" node bench/compare.mjs "$CPP_NATIVE" engine/royal100 1 speed
CARGO_PROFILE_RELEASE_DEBUG=1 make -C engine worker
perf record -e cycles:u -F 1999 -o royal100-native.data -- \
  taskset -c "$CPU" node bench/compare.mjs "$CPP_NATIVE" engine/royal100 1 speed
perf report --stdio --sort comm,symbol -i royal100-native.data
taskset -c "$CPU" node bench/compare.mjs "$CPP_NATIVE" engine/royal100 1 endings
```

### Quiet-move ordering

A second native pass used `e777610` as the Rust baseline. At fixed depth,
continuation loads accounted for 1.7% of cycle samples across the four
throughput roots. On the repetition root, the inner insertion loop for
quiet moves alone accounted for 3.5%.

The quiet stage now looks up the four continuation rows once, after
captures and refutations have updated them. It partitions the high-scoring
prefix and stably sorts it, preserving the previous tie and tail order.
Only refutations need duplicate checks when appending quiet moves. The
evaluation also skips royal attack generation for a queen with no nearby
royals. Two trials that changed the move legality hot path cost more
cycles overall and were dropped.

Five alternating runs at depth 16 used the ordinary native release builds,
one search thread pinned to CPU 5 on the Ryzen 7 7700. The geometric mean
of the four median wall-time speedups was 1.024× (repetition: 1.042×).
Across all four searches and the driver, median user cycles fell from
12.75 to 12.53 billion and instructions from 42.49 to 39.66 billion.
Every iteration matched the baseline's node count, score and PV, as did
the final moves. Another 30 starting positions from the match journals
matched through depth 10. The native and both WASM black-box suites passed,
as did all 2,899 differential replay transitions.

Timed throughput rose 2.0% in geometric mean. The seven one-second samples
per root after warm-up gave these median thousands of nodes/second:

| Build | Opening | Prefix | Middlegame | Repetition |
| --- | ---: | ---: | ---: | ---: |
| Rust at `e777610` | 1175 | 1217 | 1290 | 1573 |
| Rust with quiet-stage tuning | 1192 | 1239 | 1319 | 1613 |

To repeat the timed comparison, build both versions with `make worker` and
set `BASE_NATIVE` and `NEW_NATIVE` to their absolute paths:

```sh
taskset -c "$CPU" node bench/compare.mjs "$BASE_NATIVE" "$NEW_NATIVE" 1 speed
```

### Move generation and static evaluation

At `529bac1`, native `perf record` samples at depth 16 put 42% of user
cycles in evaluation (including pawns and shelter) and 18% in move
generation, its per-move callback and `has_moves_with`. The callback
alone took 12% on a four-second search of the repetition root. `objdump`
showed a register-saving function call even for moves that needed no
further legality checks.

Moving the detailed checks out of line lets the compiler inline the common
case in each move loop. Without a prince, non-king moves can also take
this path if there are no checks, pins or opposing coronation rights.
En passant retains its separate occupancy test. A small table supplies
single-square masks in place of variable 128-bit shifts.

The static score cache now holds 131,072 native entries in the same 1 MiB.
The index covers the low 16 key bits, leaving room for the clamped score
alongside the remaining 48 bits. Evaluation also reuses queen rays before
pin restrictions and skips a bishop ray calculation when its diagonals
miss the enemy king ring.

On the Ryzen 7 7700, CPU 5, one thread, the same alternating one-second
benchmark as above improved **9.2%** in geometric mean. Median throughput
in thousands of nodes/second after warm-up:

| Build | Opening | Prefix | Middlegame | Repetition |
| --- | ---: | ---: | ---: | ---: |
| Rust at `529bac1` | 1195 | 1239 | 1314 | 1616 |
| With move generation and evaluation changes | 1299 | 1357 | 1433 | 1768 |

At depth 16, five alternating runs after one warm-up pair gave a 1.090×
geometric mean speedup. Median user cycles for all four roots including
the driver fell from 12.49 to 11.44 billion, instructions from 39.65 to
36.46 billion. Each iteration's node count, score and PV matched, as did
the final moves. Another 30 journal positions matched through depth 10. The
native and both WASM black-box suites and all 2,899 differential replay
transitions passed.

Both builds counted 64,198,954 nodes at start-position perft 5.
`hyperfine` on CPU 2 measured 592.0 vs 359.9 ms mean wall time for
two consecutive perft 5 commands per process, including driver and engine
startup (one warm-up, five measured runs per build).

To compare fixed work, build each version with `make worker` and run
from the updated checkout. `bench/fixed.mjs` writes root times to stderr
and search traces with timing fields removed to stdout.

```sh
perf stat -e cycles:u,instructions:u,branches:u,branch-misses:u -- \
  taskset -c "$CPU" node bench/fixed.mjs "$BASE_NATIVE" > base.txt
perf stat -e cycles:u,instructions:u,branches:u,branch-misses:u -- \
  taskset -c "$CPU" node bench/fixed.mjs "$NEW_NATIVE" > new.txt
diff -u base.txt new.txt
```

### Multi-threaded static evaluation

With eight native search threads at `d8b7946`, `perf record -e cycles:u`
put 38% of samples in static evaluation, including pawn and shelter work.
The workers had private score caches even when they reached the same
position. A short trial with eight threads and 375 ms per search found
that pooling all 8 MiB outperformed sharing just 1 MiB. The earlier
`perf` hot spot in quiet scoring also showed up in local cache fills,
but filtering refutations by destination did not improve throughput.

Each search job now carries a reference to the engine's score cache.
One relaxed atomic load reads the key and score together. Concurrent
replacement can cost another evaluation, but cannot mix two entries.
Halfmove scaling remains local, as do the larger pawn and shelter records.
The table size rounds the worker count up to a power of two, capped at
8 MiB native or 4 MiB WASM. At four and eight threads the total score
cache allocation matches the previous per-worker caches combined.
Shrinking the pool keeps the table so the operation needs no allocation.
The 50-cycle WASM stress run completed 2,070 immediate stops and all
nine table builds. Linear memory peaked at 282.31 MiB. Chromium passed
the pool resize and failure tests in both modes.

The opt-in `journal` benchmark replays 6, 35 and 65 actions from the first
game of each pair in `royal-10-threaded.jsonl`, including a pending
coronation. It alternates engines, discards one warm-up round and takes
the median of three 250 ms searches per position. Both timed benchmarks
check the returned action against the root's legal actions. Individual
scores, PVs and moves can vary with thread scheduling.

On the Ryzen 7 7700, `speed` gave the following medians in thousands of
nodes/second (baseline / pooled). The last column is the geometric mean
of the four ratios. The four-thread run was repeated on CPUs 4–7 after
seeing outliers below half the median on CPUs 0–3 (initial gain 1.7%).

| Threads | Opening | Prefix | Middlegame | Repetition | Change |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4 | 4993 / 4982 | 5089 / 5212 | 5335 / 5374 | 6867 / 7051 | +1.4% |
| 8 | 9334 / 9515 | 9513 / 9880 | 9915 / 10253 | 12874 / 13165 | +2.9% |

`perf stat` wrapped each engine separately. Across the full `speed` run,
including warm-up, user cycles per node fell from 3,808 to 3,756 at four
threads and 3,985 to 3,860 at eight. At eight threads instructions per
node fell from 12,215 to 11,817 while hardware cache misses per node
rose from 5.24 to 5.46. The median completed main-thread depth was 17
for both builds at both thread counts.

At the 250 ms game budget, `journal` gave these geometric means of the
30 median throughputs, in thousands of nodes/second. The four-thread
repeat used the same CPU change as `speed` (initial gain 3.0%).

| Threads | Baseline | Pooled | Change | Faster positions |
| --- | ---: | ---: | ---: | ---: |
| 4 | 6208 | 6372 | +2.6% | 23/30 |
| 8 | 11726 | 12340 | +5.2% | 29/30 |

Median completed depth remained 15 in each case. These are throughput
measurements; playing strength was not tested. The saved C++ worker
confirmed all 608 timed answers in the reported runs were legal,
including 16 coronation choices.

The single-thread depth-16 traces and another 30 depth-10 journal roots
matched the baseline. Rust tests, native and both WASM black-box suites
and 2,899 differential replay transitions passed.

```sh
for mode in speed journal; do
  taskset -c 4-7 node bench/compare.mjs "$BASE_NATIVE" "$NEW_NATIVE" 4 "$mode"
  taskset -c 0-7 node bench/compare.mjs "$BASE_NATIVE" "$NEW_NATIVE" 8 "$mode"
done
```

### Staged move generation in threaded searches

At `38587b0`, an eight-thread `journal` profile on the Ryzen 7 7700 put
37.5% of user cycles in `Search::step`, 9.8% in `Position::generate` and
6.8% in its `visit_checked` callback. `perf annotate` showed the search
loop classifying moves and filling the quiet list before searching the
first capture. A cutoff on that capture discarded the entire list.

Outside check, the engine now generates captures and queen promotions
first. If good captures fail to cut off, it generates quiets, tries the
killers and countermove saved on entry, then scores the remaining stage
using the updated histories. It copies quiets into the search list as
needed and keeps losing captures in order for last. The root respects
the supplied move list. Evasions still use the full generator.

Destination masks route possible direct checks with a prince, pinned
moves, check evasions without a prince, king moves, promotions and
potential coronations through the detailed legality checks. A safe
one-square pawn push can also establish that a position has a legal move
before the generator runs.

Native `make worker` builds, baseline / staged. Throughput is the
geometric mean of each position's median in thousands of nodes/second,
excluding warm-up. The last two columns use `perf stat` around each
worker separately, dividing whole-process user counts (including
warm-up) by total completed nodes. Four threads used CPUs 4–7 and eight
used CPUs 0–7. Each configuration ran separately.

| Workload | Threads | Throughput | Change | Cycles/node | Instructions/node |
| --- | ---: | ---: | ---: | ---: | ---: |
| `journal`, 250 ms | 4 | 6373 / 7282 | +14.3% | 3241 / 2834 | 10069 / 8230 |
| `journal`, 250 ms | 8 | 12210 / 13932 | +14.1% | 3261 / 2862 | 10025 / 8194 |
| `speed`, 1 s | 4 | 5560 / 6158 | +10.8% | 3777 / 3409 | 11778 / 10219 |
| `speed`, 1 s | 8 | 10646 / 11660 | +9.5% | 3858 / 3572 | 11806 / 10243 |

All 30 journal positions and all four one-second roots improved at both
thread counts. Median completed main-thread depth stayed at 15 on the
journal. At one second it went from 16 to 17 with four threads and
stayed at 17 with eight. Thread scheduling affects depth and move
selection. Playing strength was not measured.

The saved C++ worker confirmed all 608 timed answers were legal, including
16 coronation choices. Single-thread traces matched at depth 16 on the
four `speed` roots, depth 10 on the journal and depth 9 with five PVs
and a ten-move root filter on the `speed` roots. Start-position perft 5
matched on every branch (64,198,954 nodes). Rust tests, native and both
WASM black-box suites and the 2,899-transition differential replay passed.

Use the `speed` and `journal` commands above with the two native builds.
To profile the baseline alone and inspect the move picker:

```sh
perf record -e cycles:u -F 1999 -o journal.data -- \
  taskset -c 0-7 node bench/compare.mjs "$BASE_NATIVE" "$BASE_NATIVE" 8 journal
perf report -i journal.data --stdio --sort symbol
perf annotate -i journal.data --stdio --symbol '<royal100::search::Search>::step'
```

### Pruning before position updates

At `275ae5b`, the eight-thread journal profile put 38% of user cycles in
`Search::step` and 6.7% in `Position::attackers`. The picker copied and
played every candidate before pruning. With an opposing prince, the
search already treats the move as non-checking for pruning, so it can
wait until the move survives to build the child. Without a prince the
picker still needs the child to determine check. Pending coronation
choices still run immediately.

The search loop now accepts a finished child directly and reuses its
frame for a re-search. Keeping quiet generation and scoring out of line
reduced the native `Search::step` symbol from 31.1 to 17.7 KiB. The move
layout keeps the square bytes together. Only the legality check needs
to exclude a captured attacker, so that caller masks the result instead
of passing an extra 128-bit argument to every attack query.

Eight native threads on CPUs 0–7 of the Ryzen 7 7700, same commands and
units as above (`275ae5b` / updated):

| Workload | Throughput | Change | Cycles/node | Instructions/node | Median depth |
| --- | ---: | ---: | ---: | ---: | ---: |
| `journal`, 250 ms | 14061 / 14808 | +5.3% | 2838 / 2703 | 8194 / 7748 | 15 / 15 |
| `speed`, 1 s | 11712 / 12357 | +5.5% | 3456 / 3281 | 10247 / 9683 | 16 / 17 |

All 34 positions improved. Repeating `journal` under `perf record -e
cycles:u -F 1499` with the two builds gave +5.6%, again faster on all
30 positions. The combined share of samples in `Position::play` and
`Position::toggle` fell from 5.44% to 2.71%. Short trials of a larger
score cache, paired cache entries and precomputed masks between squares
gave no consistent gain and were discarded. Playing strength was not
measured.

The saved C++ worker confirmed all 544 timed answers were legal across
the three runs. Single-thread fixed-depth and filtered MultiPV traces
matched as above, along with 90 searches limited to 1, 127, 128, 129,
1,024 or 10,000 nodes. Start-position perft 5 matched on every branch.
Rust tests, native and both WASM black-box suites and the 2,899-transition
differential replay passed.

### Delaying quiet moves until after refutations

At `82963c1`, eight-thread `journal` samples put 8.82% of user cycles in
`Frame::add_refutations`, 2.13% in its legality callback and 7.48% in
`Frame::score_quiets`. The engine generated every quiet move to check
whether the two killers and the countermove were available. A cutoff
on any of those three discarded the list.

The picker now tests ordinary refutations directly. It checks the piece
and destination on the current board and uses the generator's legality
test. Special moves and long pawn pushes still use the list, since the
picker needs to know whether a long push is the only candidate. The
root uses its supplied moves. Quiescence skips refutation lookups and
can use a single generated move directly after checking for rejection.
Quiet evasions still use continuation history for ordering.

The profile also put 14.80% of cycles in `Activity::new`. Both sides now
borrow the evaluator's pawn records. A 4 KiB table converts the open
neighbours of a prince or princess to attacks, with a test against the
original wall paths for every occupancy around every square. Slider
rays are grouped by origin and clipped with masks through the first
blocker, including the blocker itself.

Eight native threads on CPUs 0–7 of the Ryzen 7 7700, `82963c1` / updated.
The `journal` and `speed` commands above alternate builds. Throughput is
the geometric mean of median thousands of nodes/second after warm-up.
`perf stat` counted each worker separately, including warm-up.

| Workload | Throughput | Change | Cycles/node | Instructions/node | Median depth |
| --- | ---: | ---: | ---: | ---: | ---: |
| `journal`, 250 ms | 14783 / 15854 | +7.2% | 2697 / 2526 | 7740 / 7383 | 15 / 15 |
| `speed`, 1 s | 12319 / 13157 | +6.8% | 3298 / 3095 | 9714 / 9332 | 17 / 17 |

All 34 positions improved. Branch misses per node fell about 10% on
both workloads. Cache misses per node rose from 4.42 to 4.47 on the
journal and 5.19 to 5.36 at one second. Repeating the journal with both
builds under `perf record -e cycles:u -F 1499` gave +6.5% across all
30 positions. Refutation selection, quiet generation and their legality
callbacks together fell from 11.0% to 9.4% of each binary's cycle samples.
Playing strength was not measured.

The saved C++ worker verified all 544 timed answers, including 16
coronation decisions. Single-thread traces matched at depth 16 on
`speed`, depth 10 on `journal`, with filtered MultiPV and in 90
node-limited searches as above. Every branch of start-position perft 5
matched. Rust tests, native and both WASM black-box suites and the
2,899-transition differential replay passed.

### Evaluation tables and attack masks

At `4fe0836`, the eight-thread journal profile put about 32% of cycles
in evaluation, including pawns and shelter. `perf annotate` and
`objdump -dC` showed the native build copying all nine piece values to
the stack before reading one. The same pattern appeared in the threat
and pawn bonuses. Those tables now use static storage. Evaluation also
precomputes rank, file, forward-rank and king-ring masks and keeps
separate attack maps only for the four piece types queried individually.
All pieces still contribute to the combined and double attack maps.

Same `make worker` commands, eight threads on CPUs 0–7 of the Ryzen 7
7700, `4fe0836` / updated. Throughput is in thousands of nodes/second.

| Workload | Throughput | Change | Cycles/node | Instructions/node | Median depth |
| --- | ---: | ---: | ---: | ---: | ---: |
| `journal`, 250 ms | 15706 / 16168 | +2.9% | 2553 / 2475 | 7403 / 7274 | 15 / 15 |
| `speed`, 1 s | 13075 / 13483 | +3.1% | 3111 / 3008 | 9383 / 9126 | 17 / 17 |

Throughput rose on 29 of 30 journal positions and all four one-second
roots. Repeating `journal` under `perf record -e cycles:u -F 1499` gave
+2.4% (28/30). The updated profile still puts 22% of cycles in
`Search::step`, 9% in the capture and evasion generator and 8% in
quiet scoring. A branchless quiet partition reduced branch misses but
gave no throughput gain. Trials of a specialized capture generator and
a pawn recapture shortcut gave no consistent additional gain.

Across both match journals, 5,024 displayed static evaluations matched.
Another 358 positions were in check; 60 pending choices were skipped.
The saved C++ worker verified all 544 timed answers. Fixed-depth, filtered
MultiPV, node-limited and perft comparisons matched as above. Rust tests,
native and both WASM black-box suites and all 2,899 differential replay
transitions passed. Playing strength was not measured.

### Native slider attacks

At `e09ed94`, the eight-thread journal profile attributed 14.2% of
cycles to `Activity::new`, 15.1% to the tactical and quiet generators
and 6.4% to `Position::attackers`. All three clip slider rays at the
nearest occupied square. On x86-64 builds with BMI2, two PEXT instructions
now pack the relevant occupancy on each line. A lookup returns both
rays. The portable ray function builds the table at compile time and
remains the implementation for the AVX2 rules and WASM builds.

Same `make worker` builds and alternating commands as above, eight
threads pinned to CPUs 0–7 of the Ryzen 7 7700. Geometric mean of
per-position median throughput in thousands of nodes/second, baseline
/ updated. `perf stat` includes warm-up.

| Workload | Throughput | Change | Cycles/node | Instructions/node | Median depth |
| --- | ---: | ---: | ---: | ---: | ---: |
| `journal`, 250 ms | 16148 / 16597 | +2.8% | 2488 / 2419 | 7262 / 6875 | 15 / 15 |
| `speed`, 1 s | 13537 / 14054 | +3.8% | 2996 / 2896 | 9108 / 8603 | 17 / 17 |

All 34 positions improved. Repeating the journal under `perf record
-e cycles:u -F 1499` gave +2.9%. The binary grew by 611 KiB and cache
misses per node rose from 4.44 to 4.73 on the journal. PEXT performance
varies by CPU, especially on older AMD processors. No strength test was run.

Test every occupancy on each line, both with and without other squares
occupied. Run Rust tests with `RUSTFLAGS="-C target-cpu=native"` as
well as the ordinary portable build. Both passed in debug and release.
The fixed-depth, node-limited, filtered MultiPV and perft 5 comparisons
matched, as did 5,024 journal evaluations. The saved C++ worker checked
all 544 timed answers. Native and WASM black-box suites and all 2,899
differential replay transitions passed.

### Pawn attacks and shelter

The `eb8fd27` eight-thread profile put about 13.6% of cycles in
`Activity::new`. Each side computed squares attacked by two friendly
pawns and repeated the calculation for the opposing king ring. Store
each side's mask once per pawn structure. Reducing the table from
32,768 to 8,192 entries brings its size from 4.5 to 1.375 MiB per
worker, saving 25 MiB across eight threads. Mix the king square into
the shelter index so moving a king back and forth can reuse both
shelters. Still verify the pawn key, king and castling rights.

Same eight-thread comparison, `eb8fd27` / updated:

| Workload | Throughput | Change | Cycles/node | Instructions/node | Median depth |
| --- | ---: | ---: | ---: | ---: | ---: |
| `journal`, 250 ms | 16731 / 17000 | +1.6% | 2402 / 2366 | 6878 / 6844 | 16 / 15 |
| `speed`, 1 s | 14098 / 14210 | +0.8% | 2878 / 2847 | 8565 / 8601 | 17 / 17 |

Throughput increased at 28/30 and 4/4 positions. Mean completed
journal depth was 15.47 / 15.39. Under `perf record` the journal
gained 0.6% with median depth 15.5 in both runs. Playing strength
was not measured. The same correctness comparisons passed, including
5,024 evaluations and 544 legal timed answers. The WASM stress run
completed 2,070 immediate stops, using 84.75 MiB at depth 10 and
232.38 MiB after all endgame tables and pool resizes. All four
Chromium pool tests passed with the revised allocation ceiling.

### Quiet move partitioning

At `e0fe751`, an eight-thread `perf record` of branch and cache misses
on a short journal run (130 ms, two rounds) put 11.6% of branch misses
in `score_quiets`. Collect up to 64 score comparisons in a bit mask,
then visit the set bits in ascending order. Each swap moves a selected
move to its own or an earlier slot, so the mask stays valid. Native
disassembly shows vector comparisons. A test compares the full move
list to the original partition, including ties and the unsorted tail.

Same eight-thread comparison, `e0fe751` / updated:

| Workload | Throughput | Change | Cycles/node | Branch misses/node | Median depth |
| --- | ---: | ---: | ---: | ---: | ---: |
| `journal`, 250 ms | 16752 / 17008 | +1.5% | 2385 / 2345 | 17.65 / 16.35 | 15 / 15 |
| `speed`, 1 s | 14144 / 14174 | +0.2% | 2867 / 2848 | 17.75 / 17.19 | 17 / 18 |

The journal improved at 26/30 positions and gained 0.7% on repeat
under `perf record`. The one-second result was within run-to-run
variation (2/4 improved). All 544 answers were legal. The same search
traces, perft 5 branches and 5,024 evaluations matched `e09ed94`.
Rust checks, native and WASM suites, Chromium pool tests and 2,899
differential transitions passed. Playing strength was not measured.

### Slider alignment and combined result

In the `5a4fde4` native binary, `nm -SC` showed the slider table
starting at `0x21f70`. The pair of 32-byte line descriptors for a
rook or bishop straddled two cache lines. With 64-byte alignment the
table starts at `0x21f80`. Against `5a4fde4`, throughput rose 0.7%
on the journal and 0.8% at one second. Cache misses per node dropped
from 4.86 to 4.78 and 5.78 to 5.71 respectively. The gain was small:
a repeat under `perf record` measured +0.2% on the journal.

Direct comparison of `e09ed94` / updated including all four changes,
eight native threads on CPUs 0–7 of the Ryzen 7 7700:

| Workload | Throughput (knodes/s) | Change | Cycles/node | Instructions/node | Median depth |
| --- | ---: | ---: | ---: | ---: | ---: |
| `journal`, 250 ms | 16065 / 17017 | +5.9% | 2496 / 2350 | 7259 / 6880 | 15 / 15 |
| `speed`, 1 s | 13513 / 14299 | +5.8% | 3013 / 2826 | 9110 / 8634 | 17 / 17 |

Throughput rose at 29/30 journal and 4/4 one-second positions. The
`perf record` repeat gained 5.0% on the journal. All 544 timed replies
were legal. These runs measure throughput; playing strength and
performance on other CPUs remain unmeasured.

### Rules latency

Host startup to ready in ms and round-trip p95 in **microseconds**, C++ / Rust.

| Target and transport | Startup | inspect | apply |
| --- | ---: | ---: | ---: |
| Native JSON worker | 15.67 / 4.10 | 37.06 / 26.91 | 43.74 / 29.41 |
| Native UCI | 18.03 / 2.33 | 33.43 / 29.31 | 45.37 / 33.07 |
| AVX2 JSON worker | 14.17 / 4.27 | 36.64 / 26.62 | 40.50 / 27.96 |
| AVX2 UCI | 15.42 / 2.81 | 36.61 / 30.61 | 41.94 / 31.69 |
| Node WASM, one thread | 43.40 / 13.50 | 1095.53 / 158.77 | 1088.46 / 57.17 |
| Node WASM, two threads | 53.57 / 23.85 | 1121.76 / 172.13 | 1085.05 / 41.43 |

All ratios are below 1.25. The old WASM loader schedules timer callbacks
per message, so the WASM comparison includes a substantial transport cost.

### Browser throughput

Headless Chromium 159, two pinned physical cores, same roots and order
as Linux. The reference loader and module were served from an isolated
Playwright route with COEP enabled. Each engine used a separate page;
only one searched at a time. C++ / Rust in thousands of nodes/second:

| Module | Opening | Prefix | Middlegame | Repetition | Geometric mean Rust/C++ |
| --- | ---: | ---: | ---: | ---: | ---: |
| Single | 824 / 698 | 822 / 742 | 847 / 797 | 1190 / 900 | 85.9% |
| Two threads | 1591 / 1413 | 1655 / 1419 | 1676 / 1523 | 2403 / 1800 | 84.8% |

Single-thread median depths were 16,15,14,16 / 16,14,15,17. Startup
took 54.99 / 19.41 ms, and maximum wall time was 1,003.44 / 1,000.20 ms.
At two threads the depths were 16,15,14,17 / 16,14,14,16; startup
was 87.37 / 28.27 ms and maximum wall time 1,001.98 / 1,000.35 ms.

Node WASM verified the same two mates and 1,590,379 perft nodes. Times
in ms, C++ / Rust:

| Mode | Perft 4 | Cold R | Warm R | Resumed R | Cold BN | Warm BN | Resumed BN |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Single | 35 / 18 | 47 / 61 | 2.14 / 0.07 | 67 / 89 | 3430 / 4657 | 2.14 / 0.06 | 2783 / 4676 |
| Two threads | 37 / 16 | 44 / 53 | 2.16 / 0.06 | 58 / 76 | 3445 / 4639 | 2.11 / 0.09 | 2837 / 4669 |

Depth-8 wall times in ms: single 58.50,35.38,16.38,18.42 /
50.68,12.73,7.31,19.89; two threads 50.18,20.50,20.22,15.69 /
38.06,11.09,15.82,5.53. The first opening includes VM warm-up.

### Playing strength

The agreed exploratory sample used 10 opening pairs per native configuration
at `7bf0d99`. Seed 100960 gave the same five six-ply standard prefixes and
five Royal 960 starts in both runs. Each opening was played twice with
colours reversed and fresh processes for each game. The one-thread run used
CPU 7 and the two-thread run used CPUs 0 and 1. Each turn had 250 ms and
one 25 ms grace period, including any coronation decision and reply.
Stats in the last three columns are C++ / Rust.

| Threads | Rust W/D/L | Score | Pair bootstrap 95% CI | Search seconds | Turns over 250 ms / total | Forfeits |
| --- | --- | --- | --- | --- | --- | --- |
| [1](rust-matches/royal-10-single.jsonl) | 13/1/6 | 67.5% | 45–90% | 306.31 / 306.30 | 1215 of 1256 / 123 of 1260 | 0 / 0 |
| [2](rust-matches/royal-10-threaded.jsonl) | 14/2/4 | 75% | 52.5–92.5% | 319.32 / 319.15 | 1270 of 1351 / 188 of 1355 | 0 / 0 |

The percentile intervals use 10,000 resamples of whole opening pairs,
seed 100960. The lower bound equals the proposed 45% floor at one thread
and exceeds it at two. With only ten independent pairs each, the intervals
are wide. These exploratory results do not establish release strength.
The earlier two-pair pilots (3/0/1 each) are excluded. The 400-pair trials
are deferred.

The saved C++ and packaged AVX2 Rust workers independently replayed all
5,402 actions across the 40 games, including opening moves. They agreed on
37 mates, two insufficient-material draws and one fifty-move draw. The
longest measured turn was 252.79 ms. All five `bench/match.test.mjs`
tests passed, including the independent replay and paired bootstrap tests.

Replay the recorded games with a local worker, without timed searches:

```sh
for file in plan/rust-matches/*.jsonl; do
  node bench/replay-match.mjs "$file" engine/royal100
done
```

For a new comparison, set `LOG` to a fresh persistent directory and run
each configuration on idle cores. Use `PAIRS=400` for the full sample.

```sh
PAIRS=${PAIRS:-10}
for threads in 1 2; do
  node bench/match.mjs "$CPP/royal100" engine/royal100 "$PAIRS" "$threads" 100960 \
    "$LOG/match-$PAIRS-$threads.jsonl" > "$LOG/summary-$PAIRS-$threads.log"
done
```

Repeating a command resumes from completed games. Journals include engine
SHA-256 checksums, complete action lists, clocks, results and the opening
for each colour. The runner verifies both engines after each action, uses
the UI's irreversible-move checkpoints to stay within the protocol limit,
and reports statistics for completed pairs only. An interrupted game is
replayed from its opening; a mismatched configuration or journal fails.

`node bench/replay-match.mjs JOURNAL [WORKER]` verifies a completed journal
with `inspect` and `apply`, starting from each game's original FEN. It
checks action legality, the side charged for each turn, the grace period,
termination, scores and reversed colours, then recomputes the paired interval
without running search. Both pilot journals passed. The verifier defaults
to `engine/royal100`; a packaged `dist/bin/rules` works too.
