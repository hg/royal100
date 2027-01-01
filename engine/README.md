# Engine notes

`src/main.rs` hosts UCI and the `--rules` JSON worker. `src/rules.rs`
also handles UCI `rules <json>`. `replay` stages one history; `install`
consumes it by verified ID. A pending coronation needs `{before,capture}`
as well as the current FEN. Decisions are actions at the same ply and keep
the same side to move. Castling actions name the rook. UCI `position` accepts
search lines including `accept` and `decline`, and also accepts the legacy
king destination for castling. If an ordinary king step has that destination,
the step takes precedence and `valid_moves` and `perft` name the rook for
castling. Use `10` in commands, `:` in save coordinates
and `55` for an empty FEN rank. The seventh-field format includes coronation
rights after castling and records the previous pawn push for en passant.

`src/board.rs` and `src/geometry.rs` share move and attack geometry.
`go perft` counts board moves. `src/search.rs` keeps an explicit stack
so `src/uci.rs` can yield during search. Each search starts with fresh
histories. `src/endgame.rs` retains completed tables and partially built
queues across searches. Only completed tables can supply a score.

`js/royal100.js` exposes `Royal100()` in browsers and CommonJS. The
dispatcher in `js/royal100.worker.js` hosts the ABI in `src/wasm.rs`.
The WASM module uses shared memory and the WASI Preview 1 thread adapter.
Its 16-thread cap includes the main search thread. Check the actual
pool with `threads` and the linear memory high water mark with `memory`.
Recheck the WASM build after stable Rust updates, especially the experimental
WASI threads ABI. See [the measurement report](../plan/rust-results.md).

Run `cargo test --locked` and `cargo test --locked --release` here.
From the repository root, `bash deploy/verify.sh` also runs clients, the
black-box suite and a local release rehearsal. Use `make -C engine worker`
before running Go integration tests on their own.
