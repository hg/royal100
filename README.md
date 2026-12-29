# Королевские шахматы 100

Вариация шахмат на доске 10×10 клеток.

Движок на основе Stockfish перенесён на Rust и работает в браузере через WASM.

Движок распространяется под GPLv3, см. [engine/COPYRIGHT](engine/COPYRIGHT).

Онлайн-версия доступна на https://royalchess100.com

# Royal Chess 100

A chess variant played on a 10×10 board.

The Stockfish-derived engine runs on Linux and in browsers through WebAssembly.

The engine is under GPL-3.0-or-later, see [engine/COPYRIGHT](engine/COPYRIGHT).

The online version is available at https://royalchess100.com

## Build the Rust engine

Use stable Rust on Linux with GNU Make. With rustup:

```sh
rustup update stable
rustup target add wasm32-unknown-unknown wasm32-wasip1-threads
make -C engine worker        # engine/royal100, optimized for this CPU
make -C engine rules         # engine/rules, x86-64 with AVX2
make -C engine install-wasm  # build and install both modules and JS into the UI
```

`make -C engine build ARCH=wasm` leaves the bundle in `engine/`. Use
`wasm-single` or `wasm-threaded` to build just one module. Cargo builds use
the committed lockfile. `BUILD_ID` defaults to `local`; pass an absolute
`NATIVE_EXE` to stage a native executable elsewhere. The C++ archive in
`engine-cpp/` is outside the build. See [engine notes](engine/README.md)
and the [migration report](plan/rust-results.md).

## Test a compiled engine binary

From the repository root, run the native black-box suite with Node.js 22 or newer:

```sh
node --test engine/tests/blackbox/*.test.mjs
ROYAL100_ENGINE=/path/to/replacement node --test engine/tests/blackbox/*.test.mjs
```

The default executable is `engine/royal100`. The suite launches the supplied executable directly, in both `--rules` and interactive UCI modes. It needs no compiler, package install, or browser. Set `ROYAL100_BUILD_ID` to check the native rules worker's expected build stamp, or `ROYAL100_TIMEOUT_MS` to override the 15-second deadline per exchange.

The suite checks rules and replay snapshots, Royal 960 castling, succession, coronation, en passant, promotion, adjudication, and ten position trees with frozen perft counts. It also checks replay installation, UCI search controls, legal principal variations, and selected tactical and solved endings. Ordinary move ordering, heuristic evaluation scores, and search speed are free to change. Perft counts board moves only; the JSON rules tests cover coronation decisions and game results.

The generated combinations tests mix rules that rarely occur together, then explore short, fixed-seed continuations. They check colour symmetry, clocks, replay, and rejection of out-of-sequence moves. A failing continuation reports its starting FEN, seed, and actions.

### WebAssembly

The bundle supports Node.js and browsers. Keep `royal100.js`, `royal100.worker.js`, `royal100.wasm` and `royal100.threaded.wasm` together:

```sh
for mode in single threaded; do
  ROYAL100_WASM_MODE="$mode" ROYAL100_WASM=engine/royal100.js node --test engine/tests/blackbox/*.test.mjs
done
```

The suite uses `rules <json>` and checks command ordering, pool sizing, listener removal and replacing a running module. Offline games use single-thread WASM for fixed depths and as a fallback when shared memory or helper startup is unavailable.

For browser integration, install the UI dependencies and run `make -C engine worker install-wasm`. Then run Playwright (set `CHROMIUM` if using a system browser):

```sh
pnpm --dir chess-ui exec playwright test browser/rules.spec.mjs browser/offline.spec.mjs
```

`bash deploy/verify.sh` runs the release checks locally with a full Git history, Rust, Go with SQLite build prerequisites, Node 26, pnpm, Chromium and Caddy. It builds and tests `dist/bin/royal100` (Go) and `dist/bin/rules` (Rust) with the same Git revision.

## Find engine loops with self-play

From the repository root, install the UI's Node dependencies (`pnpm --dir chess-ui install`) and build the native engine. No browser or WASM build is needed.

```sh
make -C engine -j8 worker
node chess-ui/scripts/self-play.mjs --depth 10 --iterations 20
```

Use `--iterations 0` to run until Ctrl+C, or `--fen '…'` to start every game from the same Royal Chess FEN (use `55` for an empty rank). Without a FEN, every game starts from a randomly generated Royal 960 position. The runner plays one game per available logical CPU by default, with a separate single-threaded engine per game. Use `--jobs N` to set the number of concurrent games or `--threads N` to set the search threads per engine. If only `--threads` is set, the default job count divides the available CPUs by that thread count, with at least one job. With one search thread per engine, a fixed FEN and depth give deterministic replays.

The runner saves only 50-move draws with detected loops. It skips endings proven drawn by the engine's endgame tables throughout the final reversible stretch, as well as bare kings, a lone bishop or knight against a bare king, and bishop-only endings where all bishops occupy squares of the same colour. In the stretch leading to the 50-move limit, it looks for positions visited at least three times or a side moving the same piece type between two squares at least twice in each direction within 12 plies. Flagged games are saved as importable `.royal100` files in `self-play-results/`, with the matching ply numbers and thread count in the `selfPlay` field. Use `--out-dir` to save elsewhere or `--engine` to test a different native build.

## Deploy from the desktop

Run `./deploy/chess.sh` to build locally and deploy directly over `ssh chess` without GitHub CI. The script uses the current working tree; `git add` any new source files first. It expects both Rust WASM targets, static Linux libraries, Go, pnpm, binutils, zstd, rsync and non-interactive SSH and sudo on `chess`.

Use `./deploy/chess.sh --check` to build, upload and verify startup against a temporary database without publishing. A live deployment backs up the previous release on `chess` and restores it if deployment checks fail.
