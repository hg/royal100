#!/bin/bash
# Build on the desktop and deploy directly to chess.
set -euo pipefail
cd "$(dirname "$0")/.."

usage="Usage: $0 [--check]  (--check stages and tests without publishing)"
case "$#:${1:-}" in
  0:) mode=deploy ;;
  1:--check) mode=check ;;
  1:-h|1:--help) echo "$usage"; exit 0 ;;
  *) echo "$usage" >&2; exit 2 ;;
esac

ssh_chess=(ssh -o BatchMode=yes chess)
if [[ $mode == deploy ]]; then
  "${ssh_chess[@]}" sudo -n true
fi
untracked=$(git ls-files --others --exclude-standard -- chess-ui engine server)
if [[ -n $untracked ]]; then
  printf 'Stage or ignore these files before building:\n%s\n' "$untracked" >&2
  exit 1
fi

stage=$(mktemp -d)
remote=
cleanup() {
  rm -rf -- "$stage"
  if [[ -n $remote ]]; then
    "${ssh_chess[@]}" rm -rf -- "$remote" || echo "Could not remove staging directory on chess: $remote" >&2
  fi
}
trap cleanup EXIT

# Snapshot working changes for a clean build without changing the Git index.
index_tree=$(git write-tree)
GIT_INDEX_FILE="$stage/index" git read-tree "$index_tree"
GIT_INDEX_FILE="$stage/index" git add -u
build=$(GIT_INDEX_FILE="$stage/index" git write-tree)
git archive "$build" deploy/package.sh engine server chess-ui | tar -x -C "$stage"

echo "Building $build on this desktop"
ROYAL100_STATIC=1 bash "$stage/deploy/package.sh" "$build" "$stage/bin"
(
  export EMSDK_QUIET=1
  # shellcheck disable=SC1090
  source "${EMSDK_ENV:-$HOME/src/emsdk/emsdk_env.sh}"
  make -C "$stage/engine" -j"$(nproc)" ARCH=wasm build
)
cp "$stage/engine/royal100.js" "$stage/engine/royal100.wasm" "$stage/chess-ui/public/engine/"
pnpm --dir "$stage/chess-ui" install --frozen-lockfile
pnpm --dir "$stage/chess-ui" build
mv "$stage/chess-ui/build" "$stage/web"
zstd -qrk16 "$stage/web"
(
  cd "$stage"
  find bin web -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
)

echo "Staging release on chess"
upload=$("${ssh_chess[@]}" mktemp -d /tmp/royal100-deploy.XXXXXXXX)
[[ $upload =~ ^/tmp/royal100-deploy\.[[:alnum:]]{8}$ ]]
remote=$upload
rsync -az -e 'ssh -o BatchMode=yes' "$stage/bin" "$stage/web" "$stage/SHA256SUMS" "chess:$remote/"

"${ssh_chess[@]}" bash -s -- "$remote" "$build" "$mode" <<'REMOTE'
set -euo pipefail
stage=$1
build=$2
mode=$3
cd "$stage"
sha256sum --check --quiet SHA256SUMS

exec 9>"$HOME/.royal100-deploy.lock"
flock -n 9 || { echo "Another desktop deployment is running on chess" >&2; exit 1; }

ready() {
  curl -fsS --max-time 5 --retry 30 --retry-delay 1 --retry-connrefused "http://127.0.0.1:$1/ready" |
    python3 -c 'import json, sys
data = json.load(sys.stdin)
print(json.dumps(data))
sys.exit(data["schema"] != 1 or data["buildId"] != sys.argv[1])' "$build"
}

# Verify the exact binaries and worker handshake on the host with an empty DB.
(
  url=http://127.0.0.1:18081
  ./bin/royal100 -listen 127.0.0.1:18081 -origin "$url" \
    -database "$stage/smoke.db" -worker "$stage/bin/rules" > smoke.log 2>&1 9>&- &
  pid=$!
  trap 'kill "$pid" 2>/dev/null || true; wait "$pid" || true' EXIT
  ready 18081 || { cat smoke.log >&2; exit 1; }
)
if [[ $mode == check ]]; then
  echo "Staged release verified; production was not changed"
  exit 0
fi

bin=/opt/royal100/bin
web=/var/www/chess
backup=$(sudo -n mktemp -d /opt/royal100/previous.XXXXXXXX)
sudo -n cp -a "$bin" "$backup/bin"
sudo -n cp -a "$web" "$backup/web"
echo "Previous release: $backup"

install_binaries() {
  local source=$1 name
  for name in rules royal100; do
    sudo -n install -o chess -g chess -m 755 "$source/$name" "$bin/.$name.next" || return
  done
  for name in rules royal100; do
    sudo -n mv -f "$bin/.$name.next" "$bin/$name" || return
  done
}

rollback() {
  local status=$?
  if (( status == 0 )); then return; fi
  echo "Deployment failed; restoring $backup" >&2
  if ! { install_binaries "$backup/bin" &&
    sudo -n systemctl restart royal100 &&
    sudo -n rsync -a --checksum --delay-updates "$backup/web/" "$web/"; }; then
    echo "Automatic restore failed. The previous release is in $backup" >&2
  fi
  return "$status"
}
trap rollback EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

install_binaries "$stage/bin"
sudo -n systemctl restart royal100
ready 8081

# Publish assets before the new index. Keep old hashed assets for open tabs.
sync=(sudo -n rsync -a --checksum --delay-updates --chown=chess:chess --chmod=D755,F644)
"${sync[@]}" --exclude=/index.html --exclude=/index.html.zst "$stage/web/" "$web/"
"${sync[@]}" "$stage/web/index.html" "$stage/web/index.html.zst" "$web/"
for host in royalchess100.com www.royalchess100.com; do
  curl -fsS --max-time 15 "https://$host/online" | cmp "$stage/web/index.html" -
  curl -fsS --max-time 15 -H 'X-Royal100-Version: 1' "https://$host/api/session" |
    python3 -c 'import json, sys; sys.exit(json.load(sys.stdin)["alias"] != "")'
  echo "Verified https://$host/online"
done
trap - EXIT
echo "Deployed $build to chess"
REMOTE
