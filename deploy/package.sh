#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
build=${1:-$(git rev-parse HEAD)}
[[ $build =~ ^[0-9a-f]{40}$ ]]
out=${2:-"$PWD/dist/bin"}
mkdir -p "$out"
make -C engine -j"$(nproc)" worker BUILD_ID="$build" NATIVE_EXE="$(realpath "$out")/rules"
CGO_ENABLED=1 go -C server build -trimpath -ldflags="-s -w -X main.buildID=$build" -o "$(realpath "$out")/royal100" ./cmd/royal100
