#!/bin/bash
# Build a complete release. The output directory defaults to dist/.
set -euo pipefail
cd "$(dirname "$0")/.."
build=${1:-$(git rev-parse HEAD)}
[[ $build =~ ^[0-9a-f]{40}$ ]]
build_info=$(git show -s --format='%cs · %h' --abbrev=10 "$build")
out=${2:-"$PWD/dist"}
mkdir -p "$out/bin"
out=$(realpath "$out")

rustc -Vv
make -C engine rules install-wasm BUILD_ID="$build" ROYAL100_STATIC=1 RULES_EXE="$out/bin/rules"
CGO_ENABLED=1 go -C server build -trimpath -tags "netgo osusergo" \
  -ldflags "-s -w -X main.buildID=$build -linkmode external -extldflags -static" \
  -o "$out/bin/royal100" ./cmd/royal100
for exe in "$out/bin/rules" "$out/bin/royal100"; do
  headers=$(readelf -l -d "$exe")
  if [[ $headers == *INTERP* || $headers == *NEEDED* ]]; then
    echo "Expected a static executable: $exe" >&2
    exit 1
  fi
done

VITE_BUILD_INFO="$build_info" \
  pnpm --dir chess-ui build --outDir "$out/web" --emptyOutDir
zstd -qrk16 "$out/web"
cd "$out"
find bin web -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
