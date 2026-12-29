#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
build=${1:-$(git rev-parse HEAD)}
[[ $build =~ ^[0-9a-f]{40}$ ]]
out=${2:-"$PWD/dist/bin"}
mkdir -p "$out"
rustc --version
go_args=()
ldflags="-s -w -X main.buildID=$build"
if [[ ${ROYAL100_STATIC:-0} == 1 ]]; then
  go_args+=(-tags "netgo osusergo")
  ldflags+=" -linkmode external -extldflags -static"
fi
make -C engine rules BUILD_ID="$build" NATIVE_EXE="$(realpath "$out")/rules"
CGO_ENABLED=1 go -C server build -trimpath "${go_args[@]}" -ldflags="$ldflags" -o "$(realpath "$out")/royal100" ./cmd/royal100
if [[ ${ROYAL100_STATIC:-0} == 1 ]]; then
  for exe in "$out/rules" "$out/royal100"; do
    headers=$(readelf -l -d "$exe")
    if [[ $headers == *INTERP* || $headers == *NEEDED* ]]; then
      echo "Expected a static executable: $exe" >&2
      exit 1
    fi
  done
fi
