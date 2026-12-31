#!/bin/bash
# One-time host preparation, run as root from the deploy directory.
set -euo pipefail
cd "$(dirname "$0")"
id chess >/dev/null
id royal100 >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/royal100 --shell /usr/sbin/nologin royal100
install -d -o root -g root -m 755 /opt/royal100
install -d -o chess -g chess -m 755 /opt/royal100/bin
install -d -o royal100 -g royal100 -m 700 /var/lib/royal100
install -m 644 royal100.service /etc/systemd/system/royal100.service
systemctl daemon-reload
systemctl enable royal100.service

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
printf '%s\n' 'chess ALL=(root) NOPASSWD: /usr/bin/systemctl restart royal100, /usr/bin/systemctl reset-failed royal100' >"$tmp/royal100"
visudo -cf "$tmp/royal100"
install -m 440 "$tmp/royal100" /etc/sudoers.d/royal100

# Validate with the host's existing common snippet and other sites before
# replacing the live site. Keep the backup outside the imported directory.
cp -a /etc/caddy/conf.d "$tmp/conf.d"
install -m 644 chess.conf "$tmp/conf.d/chess.conf"
sed "s|/etc/caddy/conf.d/|$tmp/conf.d/|" /etc/caddy/Caddyfile >"$tmp/Caddyfile"
caddy validate --config "$tmp/Caddyfile"
cp -a /etc/caddy/conf.d/chess.conf "/etc/caddy/chess.conf.$(date +%s).bak"
install -m 644 chess.conf /etc/caddy/conf.d/chess.conf
systemctl reload caddy
