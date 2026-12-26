# Королевские шахматы 100

Вариация шахмат на доске 10×10 клеток.

Работает в браузере через WASM на форкнутом/доработанном движке Stockfish.

Онлайн-версия доступна на https://royalchess100.com

# Royal Chess 100

A chess variant played on a 10×10 board.

Runs in the browser via WASM on a forked/modified Stockfish engine.

The online version is available at https://royalchess100.com

## Deploy from the desktop

Run `./deploy/chess.sh` to build locally and deploy directly over `ssh chess` without GitHub CI. The script uses the current working tree; `git add` any new source files first. It expects the desktop toolchain, Emscripten at `~/src/emsdk` (or set `EMSDK_ENV` to its `emsdk_env.sh`), and non-interactive SSH and sudo on `chess`.

Use `./deploy/chess.sh --check` to build, upload and verify startup against a temporary database without publishing. A live deployment backs up the previous release on `chess` and restores it if deployment checks fail.
