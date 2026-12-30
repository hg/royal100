#!/bin/bash
# Run from a full checkout, with UI dependencies, Playwright and Caddy installed.
set -euo pipefail
cd "$(dirname "$0")/.."
build=$(git rev-parse HEAD)
(
  cd engine
  cargo fmt --check
  cargo clippy --locked --all-targets -- -D warnings
  cargo test --locked
  cargo test --locked --release
  make worker
)
suite=(node --test engine/tests/blackbox/*.test.mjs)
"${suite[@]}"
node --test bench/*.test.mjs
node chess-ui/browser/rules.mjs
node chess-ui/browser/search.mjs
go -C server test -count=1 ./...
bash deploy/package.sh "$build"
ROYAL100_ENGINE=dist/bin/rules ROYAL100_BUILD_ID="$build" "${suite[@]}"
pnpm --dir chess-ui test
ROYAL100_WASM=dist/web/engine/royal100.js "${suite[@]}"
ROYAL100_RELEASE_BIN="$PWD/dist/bin" pnpm --dir chess-ui exec playwright test
REHEARSE=1 pnpm --dir chess-ui exec playwright test browser/release.spec.mjs
