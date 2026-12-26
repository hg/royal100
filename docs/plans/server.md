# One Royal Chess 100 executable

**Status: proposed.** Build one `royal100` executable for Linux amd64. Run it directly to play on the desktop, or start `royal100 serve` under systemd to host the site. One file ships per release. Go serves HTTPS, static assets, the API and WebSockets. The same executable runs the two supervised native rules workers as child processes.

## Estimate and trade-offs

| Work | Estimated production lines added or changed |
| --- | ---: |
| Replace Caddy: routing, headers, compressed files, TLS, listeners and shutdown | 300–450 |
| Link the C++ worker, embed the web build and package one executable | 90–150 |
| Merge the desktop launcher and keep portable builds | 60–100 |
| systemd, installation, release and rollback scripts | 70–120 |
| **Total** | **520–820** |

Allow another **300–500 lines of tests and rehearsal changes**, roughly **3–5 engineering days** including cutover rehearsal. These are estimates before deleting the old launcher, proxy configuration and deployment steps. No game protocol, schema, rules or save migration is needed.

**Feasibility checked locally.** A temporary static Linux amd64 build linked the existing Go service, SQLite and native C++17 objects through a small C entry point. It started two `/proc/self/exe --rules` children, reached readiness with a temporary database and shut down cleanly. All 61 [rules requests](../../chess-ui/browser/rules.mjs) matched the standalone engine. The stripped prototype was about 12 MiB. Budget roughly 15–18 MiB with the browser build and automatic HTTPS. The prototype excluded those two pieces and desktop startup.

This is reasonable if one-file releases are the priority. A frontend change now requires a service restart and a brief reconnect for players. A stopped executable also takes the hosted offline page down. Desktop play remains independent. Use HTTP/1.1 and HTTP/2 initially; drop Caddy's HTTP/3 and dynamic compression. Keep precompressed static assets.

## Operating modes

| Command | Behavior |
| --- | --- |
| `royal100` or `royal100 desktop` | Bind only to `localhost:16810`, open `http://localhost:16810/` in the default browser and serve the embedded offline app. |
| `royal100 serve -host chess.example.org` | Host the embedded frontend and online games over HTTPS. Repeat `-host` for additional names. Keep readiness private at `127.0.0.1:8081/ready`. |
| `royal100 serve -static-only` | Explicit maintenance mode: serve the site over HTTPS with online endpoints returning 503. Skip the game database and workers. Never report online readiness. |
| `royal100 --rules` | Internal child entry point. Run the existing line-oriented rules protocol over stdin/stdout with no listeners or database. |
| `royal100 version` | Print the build ID, target and available modes without starting services. |

Default to desktop so double-clicking never exposes a listener to the network. Reject unknown modes and flags. Require explicit hostnames in public mode and derive allowed origins, redirects and certificate names from that list. Keep development and test listeners explicitly loopback-only. Refuse a development clock on public listeners.

## Milestones

Complete and commit each milestone separately. Record the checks and any deviations here. Keep rehearsals local and use the desktop build for direct deployment to `air` while testing. Pushing `master` triggers the [production workflow](../../.github/workflows/deploy.yml).

### 1. Share the frontend and desktop launcher

- [ ] Consolidate [desktop/main.go](../../desktop/main.go) and [the service command](../../server/cmd/royal100/main.go) under `server/cmd/royal100`. Put common HTTP serving in `server/internal/web`. Move browser launch and platform-specific commands into a small desktop package. Print the URL if launching fails; report a port conflict without switching ports. Add `desktop -no-browser` for tests.
- [ ] Preserve the exact desktop origin. The [frontend](../../chess-ui/src/App.tsx) uses it to select offline setup, and IndexedDB saves belong to it. Keep the hosted Online link. Desktop must start without a network, systemd, chrony, SQLite files, certificates or native workers. Reject unexpected `Host` values. Never mount `/api/`, `/ws` or `/ready` locally in desktop mode.
- [ ] Build threaded WASM, run `pnpm build`, then stage the UI under an ignored directory inside the Go package for `go:embed`. Embed only the release web tree. Keep generated inputs out of source control. Use a packaging build tag and an injected `fs.FS` in tests so a clean checkout still supports Go tests and the Vite development server.
- [ ] Isolate hosted imports behind Linux/cgo build constraints. The full Linux amd64 binary supports both modes. Use the same command and UI for desktop-only `CGO_ENABLED=0` builds on the other targets in [desktop/build.sh](../../desktop/build.sh). The hosted scheduler uses Linux `CLOCK_BOOTTIME` and `timerfd`. Give unsupported `serve` invocations a clear error. Check targets against `go tool dist list`: the installed Go toolchain supports `windows/arm64` but no longer lists `windows/arm`. Document the change.

**Pass:** From an empty directory with networking disabled, open a saved game at the existing desktop origin, run a threaded computer move, exit and reload. Verify the external Online link and absence of local API requests. Cross-build supported desktop targets and smoke-test browser launch on available platforms before retiring the separate desktop module.

### 2. Package the native engine in the same file

- [ ] Factor the initialization and cleanup in [engine/main.cpp](../../engine/main.cpp) into a shared entry point. Expose one `extern "C"` function to initialize the engine, call `Rules::worker()` and shut it down. Build a static archive without C++ `main` from the native objects. Preserve the standalone UCI, `--rules`, sanitizer and WASM targets.
- [ ] Dispatch `--rules` before any server or desktop initialization. Have [the pool](../../server/internal/rules/worker.go) execute `/proc/self/exe --rules` on Linux. This pins replacement workers to the running image even after an atomic upgrade. Keep two child processes, the protocol/build handshake, deadlines and kill/replacement behavior. Only children enter the C++ rules loop. Keep injectable worker paths for development and failure tests.
- [ ] Update [deploy/package.sh](../../deploy/package.sh) to build the web tree and archive before linking, stamp both sides with the same revision, and emit only `dist/bin/royal100`. Include the archive content in Go's build inputs so a cached link cannot reuse an old engine. Use a clean release staging directory and fail on missing WASM, worker script, index or native inputs.
- [ ] Target a static Linux amd64 release using cgo, `netgo,osusergo,sqlite_omit_load_extension`, external linking and `-static`. Verify no dynamic dependencies with `readelf`. This desktop has newer glibc than `air`. Test the artifact on Ubuntu 24.04. Keep license notices and review source distribution obligations before distributing a desktop executable linked with the Stockfish-derived engine.

**Pass:** Copy only the executable to an empty directory. Compare all rules fixtures with the standalone worker, kill a child during validation, verify replacement and repeat after replacing the file on disk. Run both desktop and hosted smoke tests on that exact artifact. No executable extraction is required (`/run` on `air` is mounted `noexec`).

### 3. Serve the site directly from Go

- [ ] Replace [the Caddy routes](../../deploy/chess.conf) and [common headers](../../Caddyfile) with a public mux separate from the readiness mux. Route `/api/*` and `/ws` to [the existing transport](../../server/internal/transport/http.go) before static dispatch. Preserve version checks, request limits, secure cookies and WebSocket upgrades. Enforce the per-host HTTPS origin on mutations and upgrades. Keep apex and `www` independent for saves and sessions.
- [ ] Serve the index for `GET`/`HEAD` on `/`, `/index.html`, `/online` and `/game/<id>` with the existing ID syntax. Preserve `/?play=offline`. Use `no-cache` for HTML and stable engine URLs, immutable caching for hashed assets and `no-store` for API responses. Return real 404s for missing assets, private paths and invalid deep links. Disable directory listings. Never serve the filesystem, binary, database or ACME cache.
- [ ] Set COOP `same-origin`, COEP `require-corp`, `nosniff`, `X-Frame-Options: DENY` and the existing HSTS policy on HTTPS. Keep isolation headers on desktop HTTP. Set MIME types from the original filename, including `application/wasm`. Negotiate prebuilt zstd/gzip copies with `Vary: Accept-Encoding`, quality values and identity fallback. Do not expose compressed sidecars as routes. Check `HEAD`, validators and range behavior.
- [ ] With direct connections, derive rate limits and ticket binding from `RemoteAddr`, ignoring forwarded headers. Keep IPv4 and IPv6 `/64` grouping. Move synthetic client addresses into a test-only adapter for [the 608-socket test](../../server/internal/transport/capacity_test.go). Keep Vite development working.
- [ ] Use `golang.org/x/crypto/acme/autocert` with persistent private `DirCache`, an explicit host allowlist for `royalchess100.com` and `www.royalchess100.com`, an approved ACME account/contact and automatic renewal. Validate HTTP Host independently. Use `Manager.TLSConfig()` on TCP 443 and `Manager.HTTPHandler` on TCP 80 with a host-checked 308 HTTPS redirect preserving path and query. Support a supplied certificate/key pair for isolated TLS rehearsal. Monitor certificate expiry on both hosts.
- [ ] Bound header sizes, handshake, request and idle timeouts. Keep the clock gate, worker handshake and recovery ahead of online readiness. Fail startup on missing listeners or failed recovery. During shutdown stop admissions, close upgraded sockets explicitly, drain HTTP and finish writer shutdown before closing SQLite and the pool. Bound this by systemd's stop timeout. Keep static requests independent of online storage failures.

**Pass:** Run Go tests, race detector and vet. Test both origins, invalid hosts, redirects, forged forwarding headers, HTTP/2, WSS, access to `/ready` only through loopback, caching and isolation. Verify certificate issuance and cache reuse against a disposable local ACME test server or staging domain before production. Never use public production certificates in automated tests.

### 4. Rehearse, install and switch over

- [ ] Update [the service unit](../../deploy/royal100.service) to start `/opt/royal100/bin/royal100 serve -host royalchess100.com -host www.royalchess100.com`. Use a systemd socket unit for TCP 80 and 443, passing listeners to the unprivileged service. Validate the inherited addresses, set close-on-exec and keep the empty capability set for the service and workers. Keep the service enabled at boot so game clocks recover without waiting for a visitor. Retain `chronyc waitsync`, OS CA roots, DNS and synchronized time as host prerequisites.
- [ ] Keep `/var/lib/royal100/royal100.db` and its WAL files in place. Use `/var/lib/royal100/acme/` for certificate state, accessible only to `royal100`. Neither location is part of a release. Update [installation](../../deploy/install.sh) and the workflow so subsequent updates upload one binary to a temporary file beside the old one, verify its checksum, rename atomically, restart, then verify the expected build and schema locally and both sites publicly. Preserve a previous binary outside the upload target.
- [ ] Adapt [the packaged Playwright rehearsal](../../chess-ui/browser/release.spec.mjs) to launch the same file in hosted, maintenance and desktop modes. Replace the old Caddy fixture with direct TLS on high loopback ports. Cover startup refusal, migration rollback, three starts, recovery, reconnect, chat, replay, incompatible tabs and a saved game import. After stopping the server, explicitly start maintenance mode for the hosted offline test. Verify normal desktop play independently. Rehearse the systemd socket handoff and rollback in a disposable Linux environment.
- [ ] **Before stopping Caddy on `air`:** confirm the owner can retire `/etc/caddy/conf.d/air.conf`. It forwards other port-80 traffic to `localhost:3000`; no listener was present during inspection. If still needed, arrange its own endpoint before proceeding. Verify DNS and TCP 80/443 reachability for both chess names. Keep Caddy's configuration and certificate storage intact for rollback.
- [ ] Back up the current unit, both old binaries, web root and a consistent SQLite snapshot. Choose a quiet window. Stage the release and units without binding the live ports. Stop the old service and Caddy, start the socket and new service, then trigger and verify trusted HTTPS for both names. Check private readiness, anonymous lobby snapshots, offline WASM and service logs. Expect a brief interruption, potentially longer on first certificate issuance. Never start two writers on the production database.
- [ ] If startup, TLS or smoke checks fail, stop the new socket and service, restore the previous unit, executable pair and frontend, then start the previous service and Caddy. Preserve the latest SQLite state. This change must stay schema-compatible. After successful verification disable Caddy at boot, verify a cold restart and remove obsolete proxy/deployment files after the rollback window.

**Done when:** a fresh provisioned host needs only the executable and systemd configuration to serve the site, a normal upgrade transfers one file, and that same Linux executable launches the desktop app. Update [the online deployment notes](online.md), [developer guidance](../../AGENTS.md) and [README](../../README.md) with the final commands.
