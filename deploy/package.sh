#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
build=${1:-$(git rev-parse HEAD)}
[[ $build =~ ^[0-9a-f]{40}$ ]]
out=${2:-"$PWD/dist/bin"}
mkdir -p "$out"
# Package for the AVX2 server even when building on a newer desktop or runner.
worker_args=(NATIVE_CPU_FLAGS="-march=x86-64 -mtune=generic -mavx2")
go_args=()
ldflags="-s -w -X main.buildID=$build"
if [[ ${ROYAL100_STATIC:-0} == 1 ]]; then
  worker_args+=(NATIVE_OPT="-O3 -DNDEBUG -static")
  go_args+=(-tags "netgo osusergo")
  ldflags+=" -linkmode external -extldflags -static"
fi
make -C engine -j"$(nproc)" worker BUILD_ID="$build" NATIVE_EXE="$(realpath "$out")/rules" "${worker_args[@]}"
CGO_ENABLED=1 go -C server build -trimpath "${go_args[@]}" -ldflags="$ldflags" -o "$(realpath "$out")/royal100" ./cmd/royal100
