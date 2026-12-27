# Королевские шахматы 100

Вариация шахмат на доске 10×10 клеток.

Работает в браузере через WASM на форкнутом/доработанном движке Stockfish.

Движок распространяется под GPLv3, см. [engine/COPYRIGHT](engine/COPYRIGHT).

Онлайн-версия доступна на https://royalchess100.com

# Royal Chess 100

A chess variant played on a 10×10 board.

Runs in the browser via WASM on a forked/modified Stockfish engine.

The engine is under GPLv3, see [engine/COPYRIGHT](engine/COPYRIGHT).

The online version is available at https://royalchess100.com

## Find engine loops with self-play

From the repository root, install the UI's Node dependencies (`pnpm --dir chess-ui install`) and build the native engine. No browser or WASM build is needed.

```sh
make -C engine -j8 worker
node chess-ui/scripts/self-play.mjs --depth 10 --iterations 20
```

Use `--iterations 0` to run until Ctrl+C, or `--fen '…'` to start every game from the same Royal Chess FEN (use `55` for an empty rank). Without a FEN, the first game starts from the standard position and subsequent games use random Royal 960 positions. A fixed FEN and depth use deterministic single-threaded search.

The runner saves only 50-move draws with detected loops. It skips bare kings, a lone bishop or knight against a bare king, and bishop-only endings where all bishops occupy squares of the same colour. In the stretch leading to the 50-move limit, it looks for positions visited at least three times or a side moving the same piece type between two squares at least twice in each direction within 12 plies. Flagged games are saved as importable `.royal100` files in `self-play-results/`, with the matching ply numbers in the `selfPlay` field. Use `--out-dir` to save elsewhere or `--engine` to test a different native build.

## Deploy from the desktop

Run `./deploy/chess.sh` to build locally and deploy directly over `ssh chess` without GitHub CI. The script uses the current working tree; `git add` any new source files first. It expects the desktop toolchain, Emscripten at `~/src/emsdk` (or set `EMSDK_ENV` to its `emsdk_env.sh`), and non-interactive SSH and sudo on `chess`.

Use `./deploy/chess.sh --check` to build, upload and verify startup against a temporary database without publishing. A live deployment backs up the previous release on `chess` and restores it if deployment checks fail.
