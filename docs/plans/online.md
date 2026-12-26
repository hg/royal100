# Online play

## Scope

The start screen offers two ways to play:

- **Offline:** play against the computer or a local friend, or watch an automatic game. These modes continue to work without a server.
- **Online:** create or join a public game, watch live, or replay a finished game.

Online games are between two people. Players must play without outside assistance. Live boards offer no engine hints or evaluation, including to spectators.

Legacy browsers are unsupported. Assume threaded WebAssembly for offline play; browser compatibility requires no single-threaded fallback.

## Aliases and optional registration

Anyone can browse the lobby, watch public games and view replays or the leaderboard anonymously. Opening a link creates no account or session. Create a guest account only when someone explicitly chooses to play as a guest or register without an existing account. The server assigns a public alias that the player cannot choose or change.

**Accounts are permanent and aliases are never reused.** Keep both guest and registered accounts in the database, even if they are inactive or have never played. Registration adds password access to the existing account.

- **Play as a guest.** A long-lived cookie lets the browser return to the same alias and games. If the player loses the cookie before registering, they cannot recover that alias.
- **Register.** A guest can set a password for their current alias while they still have access to it. This preserves their game history and all active seats. Knowing someone’s public alias or game link is never enough to set a password for it.
- **Sign in.** A registered player can use their alias and password on another computer, in another browser or after clearing cookies. Signing in restores access to all their games. It does not merge accounts or transfer games from another alias.

## Lobby and multiple games

An account can play multiple games at once, in any combination of starting positions and time controls. It can hold only one seat **per game**. Watching uses no game slots.

### Game limits

| Scope | Pending (open or waiting to start) | All unfinished games, including pending |
| --- | ---: | ---: |
| Per account | 4 | 32 |
| Entire host | 32 | 256 |

Count each unfinished game once on the host and once for each seated account, even when disconnected or under review. Each pending game reserves room to start. A whitelist entry reserves no seat.

At capacity, **Create** returns `game_limit` with scope (`account` or `host`), limit (`pending` or `unfinished`) and maximum. Create no game or seat. **Join** checks only the joining account’s capacity and leaves the seat open on failure.

The lobby’s **My games** section lists all pending and running games for the current account. Show the opponent, time control, status and remaining time, and highlight games waiting for the player’s move or coronation decision.

Each browser tab displays one game at a time. Players can open games in separate tabs or switch through the lobby. Opening the same game on another tab or device shares the existing seat. Each account with an unfinished game has one reserved connection for access to all its games. Additional tabs use shared capacity. Each game’s clock runs independently, even when its board is closed or in the background.

## Creating and joining a game

The creator takes the first seat and chooses:

| Setting | Choices |
| --- | --- |
| Who can join | Anyone (default) or one specified alias (whitelist) |
| Starting position | Standard or Royal 960 |
| Creator’s color | White, Black, or random |
| Time control | 5+0, 10+10 (default), 30+20, or **Correspondence chess** |

The lobby shows the players, settings and game status. Settings are fixed at creation. If the creator chooses random colors or Royal 960, the server makes the corresponding draw when play starts. Custom positions and imported saves stay offline.

### Whitelist

The creator can restrict the second seat to one existing alias other than their own. The game stays public in the lobby and anyone can watch. Show **Join** only to the eligible player and enforce the restriction on the server.

Naming an opponent only grants permission to join. The seat stays empty until that player explicitly joins, even if they are already watching. The usual start and expiry rules apply.

### Time controls

Every online game is timed. The short presets use minutes per player plus seconds added after each move. In **correspondence chess**, each player starts with 30 days on their clock and earns 1 additional day for each move they make. Unused time carries over.

Show **Correspondence chess** prominently on every lobby listing for that preset, including games in progress. Before anyone claims a seat, show this notice beside the create or join action:

> This game can last months. Your opponent may be away for days between moves.

Derive the label and notice from the initial time control. No separate mode flag is needed. Both players must still be present to start. After that, they can return days apart while the usual clock and timeout rules apply.

### Game lifecycle

1. **Open.** The creator can cancel at any time. Joining requires the creator to be present. If their last board connection closes, they have five minutes to return before the game expires. After a server crash, count those five minutes from the last recorded confirmation of presence if no disconnect was recorded. Only the creator’s return before expiry reopens the seat.
2. **Waiting to start.** The creator cannot take the second seat. If several players try to join at once, the first eligible player gets it. Play starts automatically as soon as both players are connected to the board. Until then, either player can cancel. If play hasn’t started one minute after the second player joins, the game is canceled.
3. **Playing.** White’s clock starts at the server timestamp stored with the starting position. Seats are fixed until the game ends. Leaving the board does not count as resignation, pause the game or free a seat.
4. **Finished.** Both clocks stop, the result is final and the game moves to the archive.

A player is present while connected to that game from at least one tab on any device. Outages count toward both the five-minute and one-minute limits. Canceled and expired games release both seats without a result or archive entry.

If the server repeatedly fails to validate an action, the game shows **Under review**. If the server cannot resolve the action within 15 minutes of entering review, the game is **void**. Both seats are released and the game link shows the last confirmed position and the reason. Neither player receives a win, loss or draw.

## Clocks and interruptions

The server keeps time. A move or coronation choice must arrive during its turn and **strictly before the deadline**. A timely legal action counts even if saving or validating it finishes later. Early, illegal or incomplete moves leave the clock running. Resignations and draw responses must also beat the active deadline.

For a legal move, the clock stops at receipt and earns one increment. The opponent’s clock starts with the new position. A valid coronation choice stops the deciding player’s clock and, if play continues, resumes it without an increment.

A valid resignation or draw acceptance stops the active clock at receipt. If the command was already queued when an earlier action started a new clock, that clock keeps its full opening balance, even across a restart.

Disconnects and outages count against a running clock. **Neither player pays for the gap between a timely legal action’s recorded receipt and the next clock start**, even if the server is down for part of that gap. Once the next clock starts, completing the write, delivering the update and any subsequent outage count against that clock. There is no lag allowance.

After a restart the server waits for clock synchronization and resolves recorded actions before declaring a timeout. A rejected action leaves the original deadline in force, including through the outage.

## Promotion and coronation

**Pawn promotion** is part of the move. The player chooses the piece on their own time. If time runs out before the complete move arrives, the pawn stays where it was and the player loses on time.

**Coronation** belongs to the player whose queen was captured. With an unused right and a surviving princess, test the possible crown on the board immediately after capture. If the new queen would attack the capturer’s king and the capturer has no prince, the **capture itself is illegal**. With a prince, the attack is allowed and the usual compulsory king-capture rule applies if the player crowns.

1. The capture stands and earns the usual increment. Everyone sees the resulting board and any pending coronation.
2. On their own clock, the opponent must choose whether to turn their princess into a queen before moving. Either choice uses up the right. Capturing the princess itself removes the right without a choice.
3. Everyone sees the decision. Acceptance always crowns the princess before any reply. The game checks for mate or stalemate on the resulting position. A choice can end the game without a reply. Otherwise the same player moves with the time they have left. The decision earns no increment.

Reconnecting restores an unanswered choice. If the player runs out of time while deciding, they lose. If the game ends for any reason before an answer, the record shows the capture and leaves the choice unanswered.

## Ending a game

- **Win:** mate under Royal Chess 100 rules, opponent’s resignation or opponent’s timeout. Either player may resign at any time during play.
- **Automatic draw:** stalemate or the 50-move rule (100 consecutive half-moves without a pawn move or capture). Repetition alone never ends the game.
- **Draw by agreement:** a player can offer a draw with a move. The opponent may accept, decline or simply play their next move to decline. A coronation decision alone does not decline the offer. Offers never pause the clock and lapse when the game ends.

After any pending coronation is resolved, check board results in this order: **mate, stalemate, then the 50-move rule**. A mating move wins even on the 100th half-move. There are no takebacks, restarts or unilateral cancellations once play begins.

## Spectators, archive and chat

Anyone can watch from creation onward via the lobby or a game link. Spectators have read-only access to the board, moves, clocks and result. Their presence never affects play.

Use one permanent public link, `/game/<id>`, from creation through replay. Finished games stay public indefinitely at that link. The archive lists recent games first and can be searched by alias. Replays show the confirmed starting position, each subsequent board, moves, promotion and coronation decisions, and the original result and reason. Engine fixes never alter a replay.

Only the two players can read or send chat during play. Either can mute the other without leaving the board. Messages are limited to 500 characters and rate-limited. Chat survives reconnects and service restarts during play and is deleted when the game ends. There is no spectator chat or post-game chat.

## Leaderboard

The lobby links to a public table showing **Rank, Alias and Wins** for the **10 players with the most online wins**. Sort by wins descending, then alphabetically by alias. Guests and registered players qualify after their first win.

Each win by mate, resignation or timeout counts once across all starting positions and time controls, including correspondence chess. Draws, canceled, expired and void games contribute no wins.

This is a casual tally. Repeat opponents and immediate resignations count, so players can inflate their totals by arranging wins. Accept that limitation. There is no minimum move count, opponent quota or prize.

## Implementation plan

### Milestones

The site runs on one Linux machine. The links in **Stage** lead to local acceptance checks. The implementation sections below describe the contracts those checks exercise. Paths for new files and packages are proposed locations.

| Stage | Build in this order | Depends on | Done when |
| --- | --- | --- | --- |
| [1. Rules](#1-board-rules) ✅ | Action types, position transitions, native worker and WASM adapter | — | Both builds agree on legal actions, undo and results for shared fixtures. |
| [2. Search](#2-computer-search) ✅ | Private roots, choice search, principal variations and search output | 1 | A pending root returns a legal choice and finds the forced reply when one exists. |
| [3. Offline turns](#3-offline-turns) ✅ | Worker lifecycle, bounded validation, clock transitions, human and computer turns | 2 | Timely actions survive slow validation; a broken engine releases the caller and settles the clock. |
| [4. Saves](#4-offline-saves) ✅ | Replay verification, migration, version-2 checkpoints, exit and undo | 3 | Legacy and new games survive reload, rollback and worker replacement. |
| [5. Match](#5-match-controller) ✅ | Native worker client, deterministic match transitions and scripted players | 1 | Two players finish a timed game without HTTP, SQLite or a browser. |
| [6. Durability](#6-durability-and-recovery) ✅ | SQLite migrations, writer, receipts, deadlines, review and startup recovery | 5 | The same match survives a process kill at each commit boundary. |
| [7. Identity and lobby](#7-accounts-and-lobby) ✅ | Accounts, sessions, seats, limits, start and expiry | 6 | Concurrent requests cannot duplicate an identity, seat or start. |
| [8. Connections](#8-connections-and-presence) ✅ | Admission, subscriptions, presence, replacement and revocation | 7 | One reserved connection can reach every seated game without creating false presence. |
| [9. Browser play](#9-browser-play-and-replays) ✅ | Routes, lobby, live board, spectators, archive and replay | 4, 8 | Two browsers play and reconnect; an anonymous third browser watches and replays. |
| [10. Chat and standings](#10-chat-and-standings) ✅ | Private delivery, deletion and leaderboard queries | 9 | Only players receive chat, and wins agree with the archive. |
| [11. Release](#11-release-rehearsal) ✅ | Package, proxy, rehearse migration and restart | 10 | A local production build serves offline and online games across an upgrade. |

Stages 2–4 and 5–8 can proceed independently once the stage 1 fixtures pass. Use in-memory history in stage 3, seeded identities and seats in stages 5–6, simulated connections in stage 7 and a small browser protocol client in stage 8. Land coupled changes together: switch the offline engine and its callers together, enable version-2 writes only with a working reader, and expose the online entry point only with a working service. Since `master` deploys automatically, rehearse each release candidate before merging it.

**Implementation guide:** [rules interface](#rules-interface) · [search](#computer-search) · [offline operations](#offline-validation-and-recovery) · [saves](#offline-play-and-saves) · [Go service](#go-service-layout) · [storage](#sqlite-layout) · [ordering](#timed-actions) · [identity](#identity-and-access) · [wire protocol](#http-and-websocket-contracts) · [presence](#board-subscriptions-and-presence) · [UI](#browser-implementation) · [release](#release-procedure).

### Components and deployment

One **Go service** in `server/` owns all live games, clocks and connections. It uses a local SQLite file and two native rules workers.

Reuse the React board and move history with a separate online controller. Caddy serves the frontend and proxies Go on the same origin. Preserve `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` for offline play. The desktop launcher can open the hosted site.

Updates will be rare, so deployment is intentionally simple. We accept a brief interruption and the possibility that players with an open tab may need to reload.

Keep tests local. Extend the [deployment workflow](.github/workflows/deploy.yml) to do three things on push to `master`:

1. Build the frontend, threaded WebAssembly engine, Go service and native worker. Use the commit SHA as `buildId` for Go and the native worker.
2. Sync the executables to `/opt/royal100/bin/`, restart `royal100` and check the build ID and schema on loopback after [normal recovery](#server-time-and-recovery). Keep SQLite under `/var/lib/royal100/`.
3. Once the service is ready, `rsync` the frontend to `/var/www/chess/`, replacing `engine/royal100.js` and `engine/royal100.wasm` in place. Check the public lobby and anonymous session.

### Browser entry points

In [App.tsx](chess-ui/src/App.tsx), the hosted `/` offers online and offline play and previews active games over the lobby subscription. `/?play=offline` opens local setup and saves, `/online` opens the lobby and `/game/<id>` opens a public game. The desktop launcher opens setup directly. Handle direct visits and history navigation. Cancel requests and subscriptions on departure. Offline sessions still require an explicit start or save load.

Fetch `GET /api/games/<id>`. Subscribe to live games over WSS. Use HTTPS alone for finished replays, including games that end during connection. Show void status or an unavailable message for missing or expired games.

In [Caddy](Caddyfile), proxy `/api/*` and `/ws` first. Rewrite only `GET` and `HEAD` for the two online routes to `/index.html`. Revalidate `index.html` on every load. Keep real 404s for missing assets.

Remove the eager engine script from [index.html](chess-ui/index.html). Only for offline play, run `useWasmCheck()` and load `/engine/royal100.js` inside the [offline worker](#offline-validation-and-recovery).

### Browser implementation

1. **Separate screen and game lifetimes.** Keep setup preferences and the explicit offline session in [App.tsx](chess-ui/src/App.tsx). Parse the pathname on startup and `popstate`; use ordinary links with same-origin navigation for the lobby and game links. Leave modified clicks and new tabs to the browser. Send in-app exits from an active offline board through the save barrier before unmounting it. A history entry alone cannot recreate an offline game. Keep the [desktop launcher](desktop/main.go) on its existing localhost origin for saved games; open Online at the hosted HTTPS origin.
2. **Extract the board view.** Change [attachBoard](chess-ui/src/pages/ChessBoard/board.ts) to consume a small interface: subscribe, position, orientation, last move, check, allowed destinations, selection and move intent. Adapt `Game` first and run the existing presentation tests. Then implement an online adapter over immutable snapshots. Keep the engine, offline settings, autosave, undo, hints, score and computer controls outside the shared view. Reuse [MoveHistory](chess-ui/src/pages/ChessBoard/MoveHistory/index.tsx) with explicit capture and decision views; a decision occupies no extra move number.
3. **Own one online connection.** In `chess-ui/src/online/`, separate HTTP decoding, session changes, socket lifecycle and snapshot reduction. Mount the owner above `OnlineLobby` and `OnlineGame` so navigation between them changes the subscription. Track session, connection and view generations. Abort obsolete fetches and dialogs, ignore stale callbacks and detach listeners on cleanup, including React Strict Mode remounts. Keep command IDs and outcomes separate from the currently viewed board.
4. **Build the lobby.** Render public listings while signed out. Add explicit guest, register, sign-in and sign-out flows, then My games, create, join, cancel and watch. Use the fixed presets and alias restrictions above. Preserve form values on recoverable errors. Show availability, capacity reasons and the correspondence notice before submission. Navigate to the game returned by a successful create or join, then subscribe to its board. A seat alone does not establish presence.
5. **Render live play from confirmed state.** Rotate the board for Black once colors are known. Enable destinations only for the current mover with a synchronized snapshot, no outstanding move and no pending choice. Restore Chessground’s pieces after a local drag until confirmation. Collect a required promotion before submitting; cancel the dialog on revision change, loss of access or game end. For a pending crown, show the capture to everyone and offer both choices only to the deciding player. Preserve a selected draw offer with the submitted move. Keep resignation and draw responses independent of move input.
6. **Handle interruption.** On a gap, disconnect or background resume, disable submissions and refresh the session, subscription and clock sample. Derive the display from the snapshot deadline and elapsed local time. At displayed zero show that the result is pending until the server rules. Keep the last board visible during reconnection and review. Reconcile pending command IDs before enabling a second submission of the same action. A late command outcome must never rewind a newer board.
7. **Build read-only views.** Spectators receive no move controls or private data. On finish, stop live input, clear chat and switch to the recorded result. Load archive pages by cursor and replay frames by their recorded order. Keep the final result visible while stepping through earlier boards. Show a void reason at the game link and a distinct unavailable state for a missing game.

Use native forms and dialogs, keyboard focus restoration and the existing [hotkey guards](chess-ui/src/utils/hotkeys.tsx). Add messages to both [English](chess-ui/src/i18n/en.ts) and [Russian](chess-ui/src/i18n/ru.ts). Announce turn, choice, connection and result changes without announcing every clock tick.

### Rules and recorded games

**The rules of Royal Chess 100 are frozen.** Each release must read all active positions, pending choices and receipts. Either worker handles any game, including correspondence games. Go verifies each worker’s `buildId` at startup and on replacement before dispatching work. Refuse a mismatched executable. Engine bug fixes apply to the current position and unresolved or future actions under the same rules. Preserve confirmed history and finished results.

Store a versioned replay record with the starting board and each confirmed move or choice in the transaction that commits it. Include the resulting position, turn, rights, check and mate flags, pending choice, clocks and final result with reason, including endings without a board change. Keep readers for older record formats. Render these records directly without asking an engine to replay or adjudicate moves.

### Transport and reconnects

Use JSON over HTTPS for accounts, leaderboard, archive and replays. Each online tab uses one WSS connection for the lobby and its current game, including actions, presence and private chat.

Change the online protocol version only for incompatible wire changes. Require it on all API requests, including WebSocket admission. Reject a missing or incompatible version with HTTP 409 `reload_required` before processing the request. The tab disables online actions, stops reconnecting and offers **Reload**. After reload fetch fresh state before enabling play. Compatible tabs reconnect normally across builds.

Serialize subscription with game commits. Register the subscriber and enqueue a complete snapshot at game revision `R` in one operation. Include the board revision, draw offer ID, server time and active deadline. Queue subsequent revisions in order from `R + 1`. Write to the socket outside that operation.

Ignore duplicates. On a gap in game revisions, disconnect or buffer overflow, disable play until a fresh snapshot arrives.

#### HTTP and WebSocket contracts

Keep example requests, successful replies and errors in `server/testdata/protocol/`. Decode them in Go and TypeScript tests. Define opaque IDs as strings, revisions and sequences as nonnegative safe integers, and public timestamps as Unix milliseconds. Convert ranks at the [UI boundary](chess-ui/src/utils/interop.ts); a wire move uses `j10`, a Chessground key uses `j:`. Represent time controls by preset ID. The server supplies durations, colors, clocks and results.

| HTTPS endpoint | Response or effect |
| --- | --- |
| `GET /api/session` | Anonymous or current alias and a non-secret session generation for detecting replacement. No writes. |
| `POST /api/session/prepare`, `/activate`, `/recover`, `/sign-out` (all under `/api/session`) | The [session change protocol](#session-changes). Bind sign-out to the observed generation. |
| `GET /api/games/<id>` | Public status and confirmed board, or the finished/void record header and first page of frames. |
| `GET /api/games/<id>/frames?after=…&through=…` | Public frames in ascending order through the frame number in a live snapshot or final record. |
| `GET /api/archive?alias=…&before=…` | Finished games ordered by `(finishedAt, gameId)` descending, using both fields in the cursor. Resolve an exact alias to either seat. |
| `GET /api/leaderboard` | Up to ten ranked aliases and win counts. |
| `POST /api/ws-admissions` | A ticket for a specific slot and [initial view](#board-subscriptions-and-presence), or a typed refusal. |

Send the protocol version in an API header. For `/ws` carry it in the ticket binding. Return errors as `{code, …details}`; use `Cache-Control: no-store` for session, admission and live responses. Keep credentials, tickets and handles out of URLs, logs and public game data. Validate message type, length, enums, coordinate ranges and required fields before allocating work. Paginate history and archive responses. Include the last frame number in each live snapshot. Merge earlier pages by frame number without overwriting newer live updates; play never waits for old pages.

| WSS message | Required information and handling |
| --- | --- |
| `view` / `snapshot` | Requested view and generation; the snapshot echoes both and identifies the socket instance, current request window, session generation, lobby and optional board. |
| `lobby` | Replace the bounded public list and this session’s My games list together. Publish after status, presence, seat or clock-start changes. Derive ticking time locally. |
| `game` | Game ID, view generation, game and board revisions, changed public state, clock sample and any new replay frame. Send legal input options to the authorized player. |
| `command` | Command ID, kind, game ID where applicable and typed inputs. Create carries settings; join and cancel identify a game. See [playing preconditions](#playing-commands). |
| `received` / `outcome` | Echo the command ID. `received` acknowledges durable admission only. `outcome` gives the final disposition and committed revision or lobby result. Neither substitutes for a snapshot. |
| `window` / `error` | New request window, or typed failure with retry instructions where applicable. |
| `chatSend`, `chatPage`, `chatAck`, `chatMessage` | Game ID and view generation, plus text, sequence range or acknowledged cursor as appropriate. Use [separate delivery](#private-chat-delivery). |

For example, after a queen capture the deciding player first accepts the crown. Only after receiving the resolved board at revision 18 can that player submit the reply:

```json
{"type":"command","id":{"window":"W","nonce":"N1"},"gameId":"G","kind":"coronation","boardRevision":17,"choice":"accept"}
```

```json
{"type":"command","id":{"window":"W","nonce":"N2"},"gameId":"G","kind":"move","boardRevision":18,"from":"a9","to":"j9","offerDraw":false}
```

IDs above are abbreviated. Generate a random 128-bit nonce per command. Keep its immutable body until resolution. On reconnect send an exact retry for an uncertain outcome; `busy` allows a retry, `request_expired` requires reconciliation, and `reload_required` ends the reconnect loop. Do not replay local UI gestures. Exclude transport metadata such as the view generation from command equality. A view change cannot cancel a committed receipt.

#### Private chat delivery

Give chat its own increasing per-game sequence, assigned in the message transaction. Keep chat catch-up independent of board updates. Recheck the session, seat and game status before sending each page or live message.

1. **Catch up.** Capture the latest committed chat sequence `H` (zero if empty). On reconnect, send messages after the tab’s last contiguous sequence through `H` in order. With no local history, show the latest page through `H` and let the player request older pages by sequence. Limit each page to 50 messages and the socket’s byte budget. Wait for acknowledgment before sending the next page.
2. **Switch to live.** Once the tab is caught up through `H`, atomically compare `H` with the latest committed sequence and subscribe at `H + 1` only if they match. Serialize this operation with chat commits. If the sequence advanced, capture the new limit, page through the difference and repeat the check. Keep new messages in SQLite during catch-up without queuing them on the socket.
3. **Resume.** Ignore duplicates and restart catch-up on a gap. Keep the cursor only with its chat history for the same game and session. On revocation or game end, cancel delivery and clear queued pages and local history.

#### Guest and connection limits

Use the client address supplied by Caddy, grouping IPv6 by `/64` and IPv4 by individual address.

- **New accounts:** Allow 5 per network and 100 overall per rolling hour. Check both quotas in the account creation transaction. Rebuild usage from creation timestamps after a restart.
- **Shared WebSockets:** Allow 60 admission attempts per network per minute, 32 slots per network and 96 shared slots overall. Count reservations and idle sockets. Limit each account to eight slots across both pools.
- **Reserved WebSockets:** Set aside one slot per account seated in an unfinished game, including during review. The [game limits](#game-limits) bound this pool at 512 accounts (608 total slots including shared capacity). Use a separate limit of 12 admission attempts per seated account per minute for that slot, independent of shared network and host quotas. One tab can switch among all the account’s games.
- **Idle connections:** Close unsubscribed sockets after 30 seconds. Ping every 20 seconds and disconnect after 60 seconds without a pong. Close sockets whose outgoing buffers fill.

Derive eligibility from committed seats, including after restart. When an account takes its first seat, move the issuing socket into its reserved slot if still connected. Keep at most seven shared slots while seated, moving another socket into the reserved slot or releasing an unused reservation if necessary. Closing the reserved socket frees the slot for that account, even if the reconnect handle is lost. When the last seat is released, invalidate outstanding reservations for the slot and move its socket into shared capacity if available. Otherwise deliver the final update and close it. Finished games remain available over HTTPS.

#### WebSocket admission and replacement

1. **Reserve over HTTPS.** Before each attempt, `POST /api/ws-admissions` with the protocol version, [intended view](#board-subscriptions-and-presence) and up to two opaque reconnect handles. Check origin, session, handles and quotas. A current handle bound to this session reuses its slot even at capacity. For a shared slot changing networks, reserve capacity on the new network until transfer. If no supplied handle matches, return HTTP 409 `stale_handle`; recheck the session before requesting a new slot. With no handles, use the account’s free reserved slot first, then shared capacity. For client limits return 429, for host capacity 503. Honor `Retry-After` on these HTTPS responses; browsers cannot read it from a failed upgrade.
2. **Issue a ticket.** Return a single-use ticket valid for 10 seconds, bound to the session (or anonymous access), network, protocol, reservation, target view and view generation. For authenticated tabs also return the matched current handle, if any, and a fresh proposed handle. Serialize matching and ticket issuance with transfers. A new reservation supersedes any earlier attempt for that slot without changing presence.
3. **Connect.** Save the returned handles in the tab before calling `new WebSocket(url, ["royal100", "ticket." + ticket])` with a base64url ticket and the `/ws` URL. Check origin and ticket bindings and consume the ticket before upgrading. Select `royal100` as the subprotocol. The upgraded socket is provisional. Its first frame must confirm the exact ticketed `view` before the original ticket deadline. Accept no commands or subscriptions on it yet.
4. **Transfer.** On confirmation, recheck the reservation, session, slot eligibility and target. Apply the [presence transition](#board-subscriptions-and-presence), install the new socket and proposed handle, invalidate the old handle and enqueue the new snapshot as one serialized operation. Close the replaced socket and ignore its late messages and close events. Failure or expiry before transfer releases only that attempt’s reservation. Closing the current socket releases its slot.
5. **Recover a lost reply.** On connection failure or no snapshot within 5 seconds, retry HTTPS admission with both saved handles. Only the current handle matches: the original before transfer, the proposed one afterwards. Replace the pair with each successful admission response. Once the new socket’s snapshot arrives, keep only its proposed handle. Ignore responses from superseded attempts.

**Lost handle or another device:** If shared admission fails and the account’s reserved socket is occupied, include `canTakeOver` in the response and offer **Use this tab instead**. Only an explicit request may replace that socket without its handle. Authenticate the same account, apply the reserved slot’s rate limit and bind the ticket to the current occupant and requesting session. Recheck both and seat eligibility at transfer. Leave the old socket active until transfer succeeds. Transfer presence only for the same board, issue fresh handles and snapshots, and never transfer private queues or expose the old session’s handle. Send the displaced tab a `replaced` close reason so it stops reconnecting until the player requests it. Other sessions remain signed in.

#### Board subscriptions and presence

Every initial connection, reconnect and takeover names exactly one view. Use `{"generation":7,"gameId":null}` for lobby only and `{"generation":8,"gameId":"G"}` for lobby plus board G. Omission is invalid. Send this object as `view` in the HTTPS body and again in the first frame, for example `{"type":"view","view":{"generation":8,"gameId":"G"}}`. The tab increments its generation on navigation, even when going back to the same game. Generation is local to a tab; compare it within the attempt or active socket, never across devices. The server assigns a separate socket instance ID to identify replaced connections.

**Before transfer:** When the route changes during admission, discard the obsolete response or close the provisional socket without confirming it. Request a new ticket for the current target. A mismatched first frame, expired attempt, lost seat eligibility for a reserved slot or failed write leaves the incumbent untouched. If the requested board has ended, expired or disappeared, return a typed redirect to a fresh HTTPS lookup and release the attempt. No presence is established. A navigation after sending confirmation may race a successful transfer; reconcile with both handles and the latest desired view.

**On a live socket:** Switch boards with `view` and a strictly newer generation. Serialize switches per socket, echo the generation on the snapshot and tag board events, chat and asynchronous fetches with their target. Ignore superseded frames. Stop accepting input immediately on navigation. If a switch fails, explicitly leave the previous board by switching to lobby or closing the socket. Only a confirmed subscription affects presence.

Maintain a set of current socket instances per `(game, account)` for seated players. Recompute membership on seat changes, including when a spectator already on the board joins. Spectators and lobby listings never count. Apply the same transition to a normal switch, replacement and explicit takeover:

| Old board → target | Presence change for this account |
| --- | --- |
| A → A | Swap the instance in place. No absent interval, expiry reset from a disconnect or duplicate start. |
| A → B | Remove from A and add to B if seated there. Apply last-leave and first-arrival effects independently. |
| A → lobby | Remove from A. Start no game on behalf of this socket. |
| Lobby or new slot → B | Add only to B if seated. Never infer B from the account’s other games. |

Serialize the old and new memberships with seat mutations, revocation, expiry, heartbeat and game commits. Use the shared writer for durable effects. Read the incumbent’s **current** board at transfer. Stage the membership delta, check expiry before refreshing presence, persist any last-creator disconnect and evaluate start conditions for the target against the resulting sets. Commit durable changes together, install the staged sets and snapshot before releasing serialization, then perform network I/O and dispatch any [start attempt](#games-before-play). On rollback discard the delta. A process crash discards all memberships; recovery uses only committed deadlines and game state.

Closing a socket removes only its own current membership. A final disconnect or revocation must invalidate access immediately and schedule durable presence work even when the shared queue is full. Fence heartbeat, close and queued input by socket instance. Recheck the instance when admitting new commands; a receipt committed before replacement retains its place. Discard old subscription queues, including on a same-board takeover. A replacement always rebuilds private state under its own session.

### Game server and rules engine

**Go manages the match:** player permissions, clocks, resignations, draw offers and final results. The server supplies the position and history.

**C++ owns the board rules.** Add `inspect` and `apply` to the [engine](engine/) alongside UCI. Return a rejection or the complete state: board, turn, rights, half-move counter, legal actions, check, pending decision and result with reason.

- **Coronation:** Use the capture-time king safety check in [`Position::legal()`](engine/position.cpp), gated on a surviving princess and an unused right. Reject an inconsistent pending state on import. After an eligible capture, defer board results and allow only accept and decline as board actions. Either choice consumes the right without advancing the turn or half-move counter. A princess capture clears the right immediately.
- **Results:** With no legal moves, use [`is_mate_if_no_moves()`](engine/position.h) to distinguish Royal mate (including mate without check) from stalemate. Otherwise draw at 100 or more half-moves. Use this same result check in the rules API and search.

**Online:** Exchange one JSON request and response per operation over standard input and output. Send the full position and any pending capture context so either worker can handle the request.

#### Rules interface

1. Add `engine/rules.h` and `rules.cpp` with typed operations independent of JSON, UCI and clocks. Use an action tagged `move`, `accept` or `decline`. Only a move contains a Stockfish `Move`. Keep the existing internal castling encoding (king to eligible rook) and require the exact promotion letter when applicable. Resolve input against the legal list before calling `do_move`. Never treat a choice as `MOVE_NULL`, `MOVE_NONE` or a square index.
2. Make pending state explicit in [StateInfo](engine/position.h). `capturedPiece` remains available for history and evaluation after a choice. It alone cannot identify a pending decision. Update initialization, incremental keys, recomputed keys, make/unmake, position inspection and debug assertions together. Test that a freshly inspected board and the corresponding in-memory branch produce the same keys, attacks, material, rights and legal actions.
3. Represent an ordinary position by the variant FEN. For pending positions also carry the pre-capture position and complete capture action, including promotion. Reconstruct the capture and compare the resulting position and eligibility on import. A FEN alone cannot reopen a choice. Validate rank lengths, piece and king counts, rights, castling rooks, counters and coordinates before passing external data to `Position::set()`. Use `55` for an empty engine rank and preserve the extra coronation-rights field.
4. `inspect(position)` returns the normalized state without mutation. `apply(position, action)` returns either a rejection with a stable code or the resulting state and recorded action. Include the moving and captured pieces, promotion, check, pending context, legal actions and board result. Pending states have two actions and no board result. Terminal states expose no playable actions. Keep resignation, timeout and offers out of this interface.
5. Add a dedicated native mode in [main.cpp](engine/main.cpp) after engine initialization. Emit a single startup record with protocol, `buildId` and readiness, then one newline-delimited JSON reply per request. Echo a request ID; direct diagnostics to stderr. In [uci.cpp](engine/uci.cpp) expose the same operation through a distinct command and response prefix for WASM. Share the codec and fixture runner. Reject malformed requests, partial replay and trailing input explicitly. Keep UCI search on its own command path.
6. In the [Makefile](engine/Makefile), register the sources and provide local targets for the native worker and rules tests. Build native and WASM objects in separate trees or clean between builds after copying artifacts. The current targets share object names. Exercise native and threaded browser builds against identical JSON vectors and compare canonical positions and sorted legal actions.

Use a batch operation for **offline replay**: accept a base plus ordered actions, apply the same transition routine to each and return normalized intermediate states or the first failing index. Install the resulting search history only after the entire requested sequence succeeds and the caller verifies it. Never silently search a partially applied `position … moves …` command. Online adjudication requires only the current confirmed state and any pending context; repetition has no online result.

#### Computer search

Replace the combined moves in [move generation](engine/movegen.cpp) and the conditional crown partway through `do_move`. In [`ThreadPool::start_thinking()`](engine/thread.cpp), build root candidates from legal actions. A pending root has two candidates, **accept** and **decline**, even when neither choice permits a reply. Carry the action type through root filtering, scoring, principal variations and output. The empty-move shortcut in [`MainThread::search()`](engine/search.cpp) must never adjudicate a pending root.

**Separate the search root from move ply.** Replace [the `ss->ply == 0` root test](engine/search.cpp#L449) with an explicit root dispatch. Only the outer iterative-deepening call owns root candidates. Track three things independently: whether this call selects a root action, how many board moves have been made (`ply`), and how many actions are in the principal variation (PV).

| Call | Candidate list | Child call |
| --- | --- | --- |
| Ordinary root | Legal root moves, subject to `searchmoves` and MultiPV | Ordinary move recursion, with the usual perspective change and depth accounting. |
| Pending root | Allowed root choices | Apply the choice and search a **non-root** resolved position at the same ply and depth, with the same score perspective and window. |
| Internal pending node | Both choices, independent of root filters | Resolve each as above, keeping the parent move and branch history. |
| Resolved node after a choice | Legal moves of that resolved board | Regular non-root search, even when `ply == 0`. |

Implement this in the following order:

1. Change [RootMove, Stack and LimitsType](engine/search.h) and [thread voting](engine/thread.cpp) to use tagged actions where they store, compare or emit root candidates and PVs. Keep the move picker, killers, capture history and square-based heuristics move-only. Parse root filters by action kind. An empty filter intersection is a request error, never a board result.
2. Route pending nodes through a choice routine **before** the move picker, depth cutoff or pruning. For each branch use independent scratch state and PV storage, preserve the previous real move, and restore the pending state even on stop. Do not push a fictitious move onto the search stack. A choice changes neither mate distance nor the side to move. Only the outer dispatcher scores, sorts and votes on root candidates. A resolved child must run [ordinary legality checks](engine/search.cpp#L591-L599) and must never look up its reply in the root choice list.
3. Use a length-checked PV of tagged actions. At most one choice can follow each board move, plus one at a pending root. Reserve `2 * MAX_PLY + 1` actions for a full line, plus a terminator if retained. Replace the [root array](engine/search.cpp#L226), [recursive array](engine/search.cpp#L460) and [unbounded append](engine/search.cpp#L956-L960). Keep scratch buffers per thread outside recursive WASM stack frames; parent and child lines must never alias, including across same-ply choices. Reset lengths on entry, cutoff and cancellation. Check bounds in release builds.
4. Preserve the choice as the first action of its root PV. Append only the selected branch’s continuation. In the one-block fixture only `accept a9j9` avoids immediate mate. Emit `bestchoice accept` or `bestchoice decline` with an optional `reply <move>` from that line. Keep `bestmove` for ordinary roots. Update info/PV formatting, stop handling, [the TypeScript parser](chess-ui/src/utils/chess.ts) and [engine types](chess-ui/src/game/engineTypes.ts) together. An unexpected response kind is a protocol failure.

This fork’s recursive search returns static evaluation directly at `depth <= 0`. Apply the following order at the root and at every search node, including that cutoff:

1. Resolve a pending coronation first. Search both choices unless an explicit root filter restricts them. Use the rules API’s C++ operation, keeping the same side, score perspective and move depth. Recompute attacks and mandatory captures on each resulting board.
2. Score mate, stalemate and the 50-move rule in that order. Remove the separate half-move shortcut in [`is_draw()`](engine/position.cpp): absence of check cannot rule out Royal mate. Preserve the [non-root guard](engine/search.cpp) on repetition scoring. Only internal nodes may return early for repetition.
3. At `depth <= 0`, evaluate only a resolved, nonterminal position. At greater depth, search its legal replies. A nonterminal root must select a legal move or choice even on repetition. Keep a legal root candidate as the fallback if search stops before completing an iteration.

For terminal checks that need only move existence, use `hasLegalMove()` in [move generation](engine/movegen.cpp). Reuse available moves. Otherwise, outside check, try a single non-promoting pawn push to an empty square first. Validate it normally. If that fails, scan the appropriate evasions or ordinary candidates until the first legal move. Share the full generator’s legality rules, including compulsory king captures, pins, castling and en passant. Exhaust candidates before declaring no moves.

Give each [search thread](engine/thread.h) its own mutable root `Position` and `StateInfo`. During [thread setup](engine/thread.cpp), initialize the board against that private storage and copy the full root state into it. Only the earlier history is shared; keep it immutable and alive until every thread has stopped. Never use the shared history as scratch space for `Position::set()`.

Apply each choice to a branch-local copy of the pending state. Link its `previous` to the pending node’s predecessor so the choice replaces that ply in the branch’s history. Keep a separate undo record for the pending node and board changes. Restore both exactly on return, cutoff or cancellation. Include rights and the pending choice in position keys so search cannot reuse a resolved position for a pending one.

Apply the selected choice through the rules API. A terminal choice ends the turn without a reply. Keep the old combined notation for legacy replay only.

**One search budget per computer turn.** When dispatching the choice search, set `searchDeadline = monotonicNow + configuredMoveTimeMs` if a move time is configured. Pass that deadline to the [engine adapter](chess-ui/src/game/engine.ts) for the reply. Just before dispatch, compute `remainingMs = floor(searchDeadline − monotonicNow)` so applying the choice and queuing the reply also consume the budget. Send `go` with `movetime` set to `remainingMs` only if positive. Keep the usual depth and game clock limits.

With less than 1 ms left, skip the reply search. Never send `movetime 0` (it disables the limit). Keep the first reply from the chosen principal variation as a suggestion. If it is legal on the resolved board, play it; otherwise play the first legal move returned by the rules API, including any required promotion. When the engine manages time from the game clocks, use the same fallback once it ends the choice search to avoid allocating time twice. A game clock timeout always takes precedence over a fallback.

#### Offline validation and recovery

**Bound the entire operation.** Replace the open-ended retry loops in [`Engine.query()` and `connect()`](chess-ui/src/game/engine.ts#L204-L263). A validation has at most **two attempts of up to 5 seconds each**, with an absolute monotonic deadline **10 seconds from submission**. These are initial local defaults; inject the time source and limits in tests. A command cannot refresh its budget by changing workers.

1. **Isolate execution.** [pre.js](engine/pre.js) can invoke `ccall` synchronously. Host `Royal100()` in a dedicated Web Worker and keep the watchdog, game clock and UI on the browser main thread. Provide an `EngineTransport` wrapper with immediate termination even before initialization completes. Resolve the WASM and pthread script URLs from `/engine/` in both Vite and desktop builds; update the [Emscripten options](engine/Makefile#L248-L259) if passing asset locations into the factory. Verify nested search threads shut down on forced termination.
2. **Start one operation.** Capture the confirmed position, verified history, complete action, submission time, running side, balance and original game deadline. Assign a game generation and operation ID. Start the watchdog before queueing; include queue wait, worker creation, readiness, replay and response decoding. Each attempt ends at `min(attemptStart + 5 s, submittedAt + 10 s)`. Compare the monotonic clock again on every completion, including after a suspended tab wakes. A late callback cannot win by running before a delayed timeout task.
3. **Retry once.** For a stall, crash, transport failure or malformed reply, detach listeners, invalidate that worker generation and terminate it. Keep the same queue slot, action and receipt time. Within the remaining budget create a fresh worker, restore the verified position and resend the action. A valid rules rejection is final. Abort, navigation, resignation, failed history verification and a superseded operation never trigger automatic retry. Share the budget with nested `connect` and replay calls. Do not wait for a failed worker to exit or dispatch a queued query against its state.
4. **Settle once.** Only the current generation and operation can commit. A legal response strictly before the attempt cutoff uses the original submission balance, even after the **game** deadline. On rejection, failed verification or exhausted budget, discard the action and award no increment. In those failure cases, charge a running clock `max(0, now − submittedAt)` across both attempts, leaving `max(0, originalGameDeadline − now)`. At zero finish by timeout immediately; otherwise rearm the original deadline. Leave an untimed or previously stopped clock stopped. Clear the watchdog, settle the caller and enqueue a checkpoint without waiting for storage. Ignore all late results.
5. **Expose failure.** For an exhausted budget with play still live, release `Game.run()` and enter an **Engine unavailable** UI state, separate from the saved game result. Show the confirmed board, clock, **Retry engine** and **Leave game**. Disable moves, choices, hints, undo and automatic searches. A running clock continues while the warning is visible and during manual recovery. Resignation, timeout and exit remain available. Cancel obsolete queued requests explicitly.
6. **Recover explicitly.** Retry engine starts a new bounded initialization and replay of the last confirmed checkpoint. Restore only the board and history; never overwrite a ticking clock with a saved balance. Verify the state and recheck timeout and generation before clearing the warning. Reopen any unanswered choice or resume the current side’s turn; the failed action is never submitted automatically. A computer may search again from that board. On failure checkpoint the current balances and return to the warning without another retry loop. A history mismatch is a load error; keep the source save intact.

Use the same bounded initialization policy for new games, restore, undo and recovery after a canceled exit. Before a game becomes playable, failure returns to setup with an error and leaves the source untouched. For an unsuccessful undo keep the original history and deadline. Cancellation for in-app exit uses the checkpoint rules below, independently of failure settlement.

The validation watchdog does not limit a requested `go` search. Keep the game clock and configured search budget authoritative. On search-worker failure or a `stop` with no final answer within 5 seconds, discard the worker, settle the search and offer the same manual recovery if play is still live. Never start another unlimited search in a background retry loop.

#### Offline play and saves

Route human and computer play, undo and restore through the WebAssembly rules interface. Replace `resolveRoyalCapture` and `getEndgame` in [position.ts](chess-ui/src/game/position.ts). TypeScript collects choices and manages clocks and history.

- **Controller phases:** Separate `ready`, `choosingPromotion`, `searching`, `validating`, `awaitingCoronation`, `engineUnavailable`, `leaving` and `finished` from the persisted game result. Keep one owner for the active operation and its `AbortSignal`. Publish a confirmed capture before requesting a choice. Allow no ordinary move while a choice is pending. Reuse the existing [promotion dialogs](chess-ui/src/pages/ChessBoard/promotionDialog.tsx) with cancellation on exit, replacement or timeout.
- **Clock API:** Add operations in [clock.ts](chess-ui/src/game/clock.ts) to sample and stop at a supplied instant and resume against a supplied deadline. Fence callbacks by timer generation. Use the existing opening-clock policy for new offline games and infer the side to resume for version 1 using [the existing restore behavior](chess-ui/src/game/game.ts#L456-L472). Version 2 records the actual running side, including no running clock.
- **Complete actions:** In [Game](chess-ui/src/game/game.ts), keep the active clock running through human input, promotion selection and computer search. A move arrives when the controller has the complete move, including any promotion piece. A coronation answer arrives separately. Apply the same rule to computer moves, fallback moves and choices.
- **Before validation:** For a running clock, sample the [monotonic time source](chess-ui/src/game/clock.ts) once at receipt. Check and stop the clock synchronously before awaiting WebAssembly. At or after the deadline, timeout wins; leave the board unchanged and any pending choice unanswered. Otherwise retain the exact balance and invalidate the old timer so `onTimeout()` cannot abort validation. A timely legal action stands even if validation finishes after the old deadline.
- **After validation:** Commit a legal move with one increment, including a terminal move. A coronation answer earns none. If play ends, stop both clocks. Otherwise, after a move start the opponent’s clock when the new position is ready, before any coronation prompt or search. After a coronation answer resume the deciding player’s clock from the retained balance. Apply [failure settlement](#offline-validation-and-recovery) on rejection or exhaustion. Ignore callbacks from a canceled or replaced game.
- **New saves:** Write version 2. Attach `pending`, `accepted` or `declined` to each eligible capture except the [ambiguous legacy records](#version-1-migration) described below. Retain the original position and `coronationPosition` for replay. Store the resolved board and check/mate flags with the answer. A decision adds no move, so [autosave](chess-ui/src/pages/ChessBoard/hooks.ts) must also checkpoint on a change of decision state. Save the result, both clock balances and totals, and which clock was running. Restore those values without charging time away or reapplying increments.
- **Saving during validation:** Checkpoint when validation starts, even if both timers are stopped. Save the last confirmed board and replay context, balances at submission and which clock was running just before submission. For a move this is the position before the move; for an answer it includes the unanswered capture. Omit unvalidated actions and unearned increments. When validation finishes, checkpoint the resulting state, including any time charged on rejection.
- **Leaving the board in-app:** If validation is outstanding, cancel it and call [`Engine.quit()`](chess-ui/src/game/engine.ts#L173-L184) to abort the queue, detach the listener and terminate the worker. Replies are untagged. Wait for the [save writer](chess-ui/src/game/savedGames.ts#L118) to commit the latest checkpoint before navigating. If the write fails, ask before leaving unsaved. If the player stays after cancellation, start a fresh engine session and restore the in-memory checkpoint and verified history before resuming the clock or accepting another action.
- **Reload, tab close or process termination:** Saving when the tab becomes hidden is best effort. On reload, recover the last committed IndexedDB checkpoint. Queued or interrupted writes may be lost. If the first write never committed, there is no new save.
- **Resume:** In a live pending position, reopen the prompt or resume computer choice search. After an answer, resume the same side’s move from the resolved board. A timeout or resignation preserves the capture and any answer already made. Finished saves never restart a clock, prompt or search, even if the choice was unanswered.
- **Undo:** Keep the existing undo limits and clock balances. Removing a capture removes its choice and restores the prior rights. Keeping a capture keeps its recorded choice, even when removing the reply. Cancel stale callbacks and resume the restored side’s clock in timed play. Never award another increment for a retained move.

#### Save implementation order

1. Split [state.ts](chess-ui/src/game/state.ts) into version-specific decoders and a normalized game model. Keep parsing separate from asynchronous engine verification. Route file import and [IndexedDB reads](chess-ui/src/game/savedGames.ts) through the same version switch, retaining the file-only timeout repair. Preserve the legacy opponent-name mapping and fractional milliseconds. Decode `runningSide` as White, Black or null. Reject a running clock on a finished or untimed game.
2. Add a typed capture record with the post-capture board, optional decision and resolved board when answered. Keep a separate original version-1 record where migration needs it. Persist `replayCheckpoint` independently of the visible history. Never serialize worker IDs, timer handles, monotonic deadlines, pending network requests or UI phases.
3. Implement [suffix verification](#offline-search-history) and [migration](#version-1-migration) in memory. Verify the proposed position and history before replacing a live game on load, recovery or undo. Round-trip through a version-2 reader before enabling writes.
4. Replace move-count-only autosave detection with an explicit checkpoint revision. Snapshot immutable data when the checkpoint is requested, before the asynchronous writer runs. Include validation start, settlement, decision, result, undo and exit. A later answer must never mutate a queued unanswered capture. Keep summary and snapshot in one strict IndexedDB transaction and preserve the current rule that resuming a save forks a new slot on subsequent play.
5. Freeze new input during exit, invalidate the operation and await the latest write for that game generation. On failure expose the leave/stay decision. If staying requires a new worker, use bounded recovery; keep the checkpoint’s clock stopped until the canceled session is restored. An already running clock in the engine-unavailable state follows the failure policy. Never let an older save completion hide a newer failure.

#### Offline search history

Supply the same history to computer turns and hints. Extend [the replay adapter](chess-ui/src/game/replay.ts) to pass a base position plus ordered moves, promotions and explicit coronation choices to WebAssembly. Start immediately before the most recent pawn move or capture, or at the initial position if neither occurred. Include that move even at a zero half-move count so the engine can reconstruct capture context.

On load, undo or worker replacement, discard undone actions and verify **each ply in the replay window** before searching. Compare the replayed state to the corresponding saved state, normalizing equivalent FEN encodings and legacy castling rights. Check pieces, side to move, castling and coronation rights, en passant, counters and pending choice. Compare at the point the format records: version 1 can include a human answer in the capture board; version 2 also records the separate decision.

For version 1, discard a candidate suffix on the first illegal action or mismatched ply, even if later boards reconverge. Try successively later saved base positions and retain the longest suffix whose every transition matches. If none matches, use the recorded position with no prior repetitions. Never discard a pending choice; report a load error if its required capture context cannot be recovered.

**Version-2 replay checkpoint:** Keep all displayed moves and saved boards. Separately persist `replayCheckpoint` with the verified base ply (0 means the starting position), full base state, any pending capture context and the normalized actions needed to replay the suffix. Preserve the original legacy records and their format through migration. On reload, check the index and base against the corresponding saved board, then verify only the suffix from that base. Reject an invalid checkpoint or mismatched suffix. Never include an earlier unverified prefix in repetition history.

Advance the checkpoint as pawn moves and captures shorten the search window. Undo within the suffix truncates its actions. Undo to or before the base rebuilds the checkpoint from the retained records at the undo target, using the version-1 suffix checks for legacy records. If undo removes the reply to an ambiguous legacy capture, verify the capture and its pending state from the saved or reconstructed command. Restore it as `pending` with that context. Save the replacement checkpoint with the shortened history. If reconstruction fails, leave the original game intact.

Rebuild the engine’s [`StateInfo` chain](engine/position.h) from the verified suffix, including previous states, repetition data, `pliesFromNull` and the captured piece. Only resolved boards can count toward later repetitions. Preserve the chain when initializing private search roots.

#### Version-1 migration

Work on a copy of the save. Preserve recorded play, clocks and results except for these repairs, in order:

1. **Stale coronation rights:** Before timeout recovery, replay comparison or strict validation, clear `S` or `s` for each side missing its princess. Normalize the starting position and every recorded and replayed board independently, so earlier positions retain their rights. Never add a right. Drop obsolete capture context for an impossible choice. Require a surviving princess of the right color, an unused right and the corresponding queen capture in [`hasPendingCoronation()`](chess-ui/src/game/replay.ts).
2. **Failed computer coronation:** On file import, apply [`recoverCoronationTimeout`](chess-ui/src/game/state.ts) only to its recognized failed-reply sequence with a genuinely eligible princess. Truncate the invalid tail after the queen capture, copy the human’s remaining time to the computer without changing totals, reopen the game at the pending choice and notify the player.
3. **False stalemate:** Keep the [mate correction](chess-ui/src/game/position.ts) for a recorded stalemate whose final board is mate. Award the win to the last mover and mark the final move as mate. Preserve the clocks and keep the game finished.

Use the saved or reconstructed capture command for a genuine pending computer choice. A human answer is already reflected in the capture board.

**Ambiguous legacy records:** The [old engine](engine/position.cpp#L1052-L1095) could suppress a requested crown while removing a captured blocker. A combined token alone cannot prove acceptance, and a surviving princess cannot prove decline. If the recorded choice and reply cannot be established and verified, preserve both recorded boards and the original capture context. Mark the capture `sourceVersion: 1` and omit its decision. Set the checkpoint base at or after the reply so neither transition enters search history.

Allow this omission only when the migrated capture and its retained reply satisfy `capturePly < replyPly <= basePly`. This record never triggers a prompt. Require explicit decisions for all new eligible captures and throughout the verified suffix. Write normalized positions and checkpoint state to version 2; keep raw legacy records separate for display. Validate version-2 state strictly without rerunning these repairs.

### Consistency and recovery

Use **SQLite** with foreign keys, write-ahead logging and `synchronous=FULL`. Persist accounts, sessions, games, starting positions, ordered actions, clock balances, absolute deadlines and pending decisions with their capture context. Keep live connections in memory. If writes fail, suspend play and recover from committed state.

Store private chat separately in SQLite. Recheck the session, seat and game status in the message write transaction. Commit before acknowledging or delivering a message. On reconnect, restore messages in order for the two players only. Delete them in the transaction that finishes or voids the game. Never include chat in replay records.

Database backups and restores are the host operator’s responsibility. The recovery guarantees below assume the latest committed database. Rolling back to an older copy can undo sign-outs, so the operator must invalidate restored sessions before reopening access.

Use a game revision to order updates. A separate board revision advances only at game start, on a move or on a coronation choice.

#### Go service layout

Create a separate Go module in `server/`. Keep the desktop build independent. Pin the SQLite driver, WebSocket library and Go dependencies in the module. Start with a deterministic match package and fake adapters, then replace one adapter at a time.

| Proposed location | Responsibilities | First executable check |
| --- | --- | --- |
| `cmd/royal100` | Configuration, startup ordering, readiness, shutdown and logging | Refuse an unusable database or incompatible worker before listening. |
| `internal/rules` | Supervise two native processes, validate frames, dispatch fairly | Alternate operations on the same fixture between workers. |
| `internal/match` | Position, seats, clocks, offers, command preconditions, outcome and replay frame | Play a scripted match with an injected clock and no goroutines. |
| `internal/store` | Migrations, transaction helpers, writer scheduling, retry outcomes, archive queries | Reopen a temporary database after every state transition. |
| `internal/service` | Serialize admission and publication, schedule validation, apply results, run recovery | Interrupt a validation and resume it once after restart. |
| `internal/deadlines` | UTC and boottime samples, deadline heap, Linux timerfd, fake timer | Advance past several deadlines without traffic. |
| `internal/identity`, `internal/lobby` | Account changes, authentication, quotas, seats, starts and expiry | Race two sessions for a seat and revoke one during admission. |
| `internal/transport` | HTTP handlers, DTOs, admission tickets, sockets, subscriptions, private delivery | Replace a half-open connection while switching games. |

**Match transition API.** Use value inputs and outputs. `Prepare(state, receipt)` checks terminal state, time and command preconditions. It yields a rejection, a controller-only transition or a rules request. `Resolve(state, receipt, rulesReply, clockSample, through)` computes the next state, receipt outcome and optional replay frame. Apply a worker result only to the same game, head sequence, board revision and validation attempt. Later receipts may change `through` while the worker runs. Sample it at commit. Keep the same transition functions for normal operation and recovery.

Build a scripted driver with two account IDs, an initial position, clock samples, submitted commands and expected outcomes. Assert invariants after **each** transition: a live position has one active side, a pending choice belongs to that side, balances are nonnegative, a rejection cannot change the board, and a terminal game has no active deadline, open offer or further board transition. Run the vectors against the pure package, the SQLite service and the public protocol.

**Worker supervision.** Start the native executable directly with a fixed argument list. Require a valid handshake before leasing a worker. Permit one outstanding request per worker. Bound response length, drain stderr separately and reject a missing, malformed, duplicate or mismatched response. Use an injected watchdog with an initial 5-second limit per dispatched operation, independent of time waiting in the fair queue. On timeout or process failure cancel I/O, kill and reap the child, replace it and apply the [validation failure policy](#validation-failures). Discard late responses from the old process generation. A legal rejection is a successful worker call. Never send a browser-supplied FEN or raw command to the online worker.

#### SQLite layout

Use numbered, transactional migrations with a schema version. Enable foreign keys and the required durability settings on every applicable connection. Use one writer connection and a bounded read pool. Keep slow reads, JSON encoding, password hashing, rules calls and socket writes outside writer transactions. Store durations and UTC instants as signed 64-bit integer microseconds, with explicit conversion at the transport boundary. Thirty days already exceeds signed 32-bit milliseconds.

| Tables | Durable fields and constraints |
| --- | --- |
| `accounts`, `sessions`, `session_attempts` | Unique public alias, optional password hash, account creation UTC and network quota key; token digest, account, generation, expiry and revocation; unused attempt binding, operation and expiry. |
| `games` | Stable ID, status, fixed settings, creator and optional whitelist account, pending deadlines, start position, current normalized position and pending context, active side, balances, start/deadline, `startThrough`, next sequence, revisions, offer and review metadata. |
| `seats` | Unique `(game, seat)` and `(game, account)`, assigned color once started. Retain player identities for finished records. Count capacity by unfinished status. |
| `receipts` | Unique `(account, window, nonce)`, canonical input, original session identifier, command class, game and seat when applicable, sequence, receipt time, observed revision, state, attempts, outcome and retry expiry. Unique `(game, sequence)` for playing receipts. |
| `frames`, `results` | Ordered, versioned frames keyed by `(game, frameNumber)`; one result per game, end time, reason and optional winning account. Store a distinct terminal frame for endings without a board change. |
| `chat` | Unique `(game, sequence)`, sending seat, text and send time. Store the high-water mark with the game. Never copy text into game events, command outcomes or logs. |

Index seats by account, unfinished games by status and deadline, unresolved receipts by game and sequence, retry outcomes by expiry, sessions and attempts by expiry, account creations by network and time, and results by winner and `(finishedAt, gameId)`. Retained receipts must survive cancellation, seat release and session cleanup; use stable identifiers and self-contained outcomes. Avoid cascading deletion from transient rows into permanent history.

**Transaction boundaries:**

| Transaction | Write together | After commit |
| --- | --- | --- |
| Account change | Attempt use, account mutation, session activation and prior revocation | Invalidate old access and notify tabs. |
| Lobby command | Capacity and eligibility decision, game/seat changes, expiry and retry outcome | Update slot eligibility, presence and listings. |
| Start | Rechecked presence and deadline, drawn colors/position, initial frame, revisions and White’s clock | Publish the starting snapshot and arm the timer. |
| Playing receipt | Original session check, retry lookup, sequence allocation, time and immutable input | Acknowledge receipt and schedule the game head. |
| Resolution | Outcome, clocks, position, decision, offer, revisions and any frame | Publish committed changes and schedule the next head. |
| Finish or void | Terminal state, balances, result/reason, outstanding dispositions, capacity release and chat deletion | Cancel timers, revoke private delivery, update listings and release reserved slots. |

When an operation ends a game, include the finish writes in **that same transaction**. A rollback cannot emit a revision or acknowledge success. Have the writer publish immutable committed changes to a single subscription owner in commit order. Serialize target changes and registrations through that same ordering point. Keep network writes asynchronous and bounded. If a crash occurs between commit and publication, reconnecting clients recover from snapshots and retained outcomes.

For the archive, page results first and join seats for aliases. Fetch frames through a separate ordered query. For standings, group finished wins by winning account, join aliases, then sort by count descending and alias ascending with a defined ordinal collation. Use a deterministic account-ID fallback. Start with indexed queries and verify the query plans against a populated database before adding a cached tally.

#### Retries and storage

Keep confirmed moves, choices, positions and results in the permanent game record. Store pending commands and short-lived retry outcomes separately. Rejected attempts never enter the replay.

- **Request IDs:** Generate a fresh random 128-bit window ID on every service start and every five minutes thereafter. Publish it in snapshots and on rotation. Never resume a window from SQLite. A command ID consists of the window ID and a client nonce. For both lobby and playing commands, check `(account, command ID)` before window expiry, seat or revision checks. An exact retry follows the pending command or returns its retained outcome, even after the game ends. Reject different input under the same ID.
- **Rotation:** Use the newest published window for new commands. At receipt under the write lock, accept unseen IDs from the current window and, for the first 10 seconds after a scheduled rotation, its immediate predecessor in this service run. Measure the overlap with `CLOCK_BOOTTIME`; the previous window closes exactly at `rotation + 10 s`. A restart closes all previous windows immediately. The overlap never extends a game deadline.
- **Expiry:** Keep pending commands until resolved, then retain the outcome for five minutes and at least until its window closes, including the overlap. An unknown ID from a closed window returns `request_expired` without executing anything. Refresh the lobby or game before asking the player to submit a new action. Never automatically resubmit an expired command under a new ID.
- **Capacity:** Create, join and cancel share 32,768 receipt slots. Each running game has a separate limit of 2,488 playing receipts, 1,244 per seat. This covers the longest window (310 seconds) at the [admission limit](#command-admission) of four commands per second plus four unresolved commands carried into that interval. Lobby traffic, other games and the opponent cannot use that seat’s allowance.
- **Cleanup:** Count pending commands and retained outcomes against their original limits, including after game end. Claim a slot in the receipt transaction. If the applicable limit is reached, reclaim expired entries there before returning `busy`. Never evict pending or still-retryable commands. Delete expired outcomes and sessions in small batches each minute and at startup. Limit command and outcome data to 1 KiB per entry; reference the game revision for larger replies.

#### Server time and recovery

Trust the host’s `chronyd` to keep time. Allow clock steps only during system startup and gradual corrections thereafter. Require `chronyc waitsync` to succeed before the game service starts. Until then, accept no play and settle no deadlines.

Use Linux `CLOCK_BOOTTIME` for elapsed time, including suspend. Store receipt times, clock starts and deadlines in SQLite as UTC timestamps. Clients count down from `deadline − serverTime` using their local monotonic clock.

Arm a Linux `timerfd` on `CLOCK_BOOTTIME` with `TFD_TIMER_ABSTIME` for the earliest game, lobby or review deadline. Rearm when the earliest deadline changes. On wake, including immediately after resuming past a deadline, sample boottime and queue all due checks through the usual per-game ordering. Recheck the current deadline and earlier receipts before settling each one. Rearm for the next outstanding deadline. No client traffic or ordinary Go timer is required to trigger expiry.

Use a heap keyed by `(dueBoottime, gameId, deadlineKind, generation)`. Invalidate old generations on clock, presence or status changes. Remove a due entry before queueing the check. While an earlier receipt blocks settlement, keep one deferred check for that game and wake it on resolution; never continually rearm an already-expired timer. A review deadline remains independently runnable. Test the scheduler with a fake timer and the Linux adapter with a real timerfd.

After synchronization, record `recoveredAt` in UTC. Check lobby and review expiry against their saved UTC deadlines. For each running game, complete these steps before admitting new actions:

1. **Inspect the last confirmed position.** Include any pending coronation, which still defers board results. If an engine fix reveals the board was already terminal, commit the [board result](#ending-a-game) before any queued action or timeout, even with no receipts pending. Stop the clocks at the balances recorded with that position and close pending receipts as game over in the same transaction. Leave finished games untouched. Apply the [validation failure policy](#validation-failures) if inspection fails.
2. **Resolve pending receipts.** Use the current legal actions, saved timestamps and [per-game sequence order](#timed-actions). A move found illegal leaves the original clock running. Refresh legal actions in reconnect snapshots.
3. **Restore the clock.** If the pre-restart clock still runs and `recoveredAt < startedAt`, shift its live `startedAt` and `deadline` back together so it starts at `recoveredAt` with its original opening balance. Persist both atomically, preserving `startThrough`, the board revision and replay records. Leave clocks started during recovery alone. Settle any timeout, then resume monotonic timing from `deadline − current UTC`. Time spent recovering counts against a running clock.

Rebuild quota counters, seat eligibility, pending work and timer generations from the database. Discard prior socket memberships, tickets, handles and command windows. Separate games awaiting review from ready games so one failed position cannot prevent the rest of the host from recovering. Reopen admission only for recovered state. On shutdown stop new admissions, complete or roll back active writes, stop dispatching work and reap workers. Never synthesize a pause, a result or a new receipt timestamp on shutdown.

#### Playing commands

Evaluate each command against the state left by earlier receipts. All require an active seat in a running game and follow the same timeout ordering.

| Command | Additional precondition |
| --- | --- |
| Move, including a draw offer | Current board revision and move clock, mover’s turn, no pending choice and a legal complete move. |
| Coronation choice | Current board revision and choice clock, and the player’s pending choice. |
| Accept or decline a draw | The supplied offer ID matches the current offer addressed to this player. |
| Resign | None. Either player can resign regardless of turn or revision. |

Persist a unique ID for each offer. A nonterminal coronation leaves it intact. A decline or a legal reply closes it; a counteroffer gets a new ID. Ending the game closes any offer. A decline alone cannot invalidate a move submitted from another tab against the same board.

For moves and coronation choices, require the submitted board revision to match both the committed revision at receipt and the revision at resolution. Require `sequence > startThrough` and `receivedAt < deadline` for that revision’s clock. The sequence establishes whether the clock had started, even across a UTC correction or equal timestamps. Time fresh receipts against the recovered deadline. The capture starts the choice clock; resolving the choice starts a fresh move clock for the same player with the remaining balance. Reject an early command without changing the board or clocks.

#### Command admission

Apply these limits across all tabs and devices, including games under review:

| Scope | New commands per rolling second | Unresolved commands |
| --- | ---: | ---: |
| Lobby commands per account | 8 | 16 |
| Playing commands per account across all games | 8 | 16 |
| Playing commands per game | 8 | 8 |
| Playing commands per seat in that game | 4 | 4 |

Authenticate and check for [retries and expiry](#retries-and-storage) first. Only new requests need a slot. Create, join and cancel use only the lobby allowance, even when rejected or sent by a seated player. For [playing commands](#playing-commands), verify the account holds a seat in the running game before reserving any playing capacity. Reserve all three playing allowances together. Reject unseated requests without a playing receipt or worker call.

Carry the original session ID with the reservation. Count reservations, queued commands and in-flight validation until rollback, resolution or voiding. Rebuild each allowance separately from pending and recent receipts on restart.

Under the write lock, recheck the original session, command ID and window in that order. For a new request, handle [create, join and cancel](#games-before-play) immediately or record a [timed action](#timed-actions) for resolution in receipt order.

When full, return a retryable `busy` response with `retryAfterMs` before writing a receipt or dispatching work. The request has no timestamp or place in line. The client may retry with the same ID; its clock keeps running under the usual rules.

Take turns between ready games, with one validation at a time per game. Never hold a SQLite transaction while waiting for a worker.

#### Shared SQLite writer

Use one write queue with 32 waiting slots. Reserve eight for durable commands, timers and recovery, and another four for new playing receipts. Lobby traffic and other writes may use only the 20 shared slots. Alternate ready work from these three classes so a lobby backlog cannot delay a playing receipt behind the entire queue. Preserve game order within play, give other games a turn and coalesce redundant presence refreshes. Leave durable work in SQLite until space is available.

Allow **50 ms** from admission through acquisition of the write lock. On overflow or wait expiry, cancel the reservation and return `busy` with no receipt. Make cancellation and lock acquisition mutually exclusive. Never report `busy` for a write that might have committed. Waiting for the writer counts against the active clock.

#### Timed actions

Serialize receipt, state changes and timeout checks per game. Allow new receipts during validation. **A sampled time is authoritative only if its transaction commits.**

1. **Receive.** In the same SQLite transaction as the [admission checks](#command-admission), confirm that the authenticated account holds the seat. On failure, release the reservation without a receipt or validation. Otherwise timestamp and persist the player, game, request ID, payload, preconditions, committed board revision and per-game sequence. Persist the increasing sequence counter on the game so cleanup and restarts never reuse a number. Commit before acknowledgment or validation.
2. **Resolve in order.** Reject actions on ended games. Otherwise check the active deadline, then command preconditions. Timeout wins at equality. Timers wait for stalled receipt writes and earlier receipts, including those already queued when the clock started.
3. **Commit.** Save the retry outcome, action, updated state, clocks and revisions together. A move leaves `old deadline − receipt time + increment`; a choice omits the increment. Rejections and draw declines leave the original deadline intact.

For each new clock, including a resumption after coronation, sample `startedAt` under the write lock after validation. Persist it with the position, `deadline = startedAt + remaining` and `startThrough`, the highest receipt sequence already committed for this game, including commands still awaiting resolution. Use zero before the first receipt. Use the same time sample to check the waiting deadline when starting White.

A receipt with `sequence <= startThrough` predates this clock even if a backward UTC correction puts `receivedAt` past its deadline. Reject moves and coronation choices queued before their clock started.

For resignations and draw responses, use `effectiveAt = startedAt` for a receipt already queued at clock start, otherwise `effectiveAt = max(receivedAt, startedAt)`. Preserve the original timestamp. Require `effectiveAt < deadline` and check the usual preconditions. A valid resignation or draw acceptance leaves `remaining = deadline − effectiveAt`, keeps the inactive balance unchanged and earns no increment. If a preceding action ended the game, its result stands.

A receipt stamped 1 ms before flag fall and committed 20 ms later is timely. A 20 ms delay committing a clock start consumes 20 ms. Discard rolled-back samples and read back uncertain commits before retrying. Notify clients only after commit.

Commit one result per game with the winning account ID, if any. Count finished games by winner for the leaderboard.

#### Validation failures

Replace a crashed or stalled worker and retry the original receipt or startup inspection. Persist the attempt count. After three failures, show **Under review** and persist `reviewUntil = now + 15 minutes`. Keep the failed operation ahead of later commands and timeout checks. Log the game, sequence if applicable, `buildId` and error for the maintainer.

Retry with a corrected build. Commit the outcome and clear review only if `now < reviewUntil`. Otherwise, including after restart, atomically void the game, stop clocks, close outstanding requests, release seats and delete chat. Notify players and keep the confirmed history at the game link. Exclude void games from the archive and leaderboard.

#### Games before play

**Create, join and cancel** each use one SQLite write transaction for admission, lobby checks, the mutation and its retry outcome. Store definitive rejections too. Acknowledge only after commit. No separate validation step is needed.

An exact retry returns the original game ID for create, the original seat for join even after play starts, or the cancellation confirmation even after seat release. Keep these responses independent of the current game row. A rollback leaves neither a mutation nor an outcome.

- **Capacity:** Enforce [game limits](#game-limits) against persisted seats and games in the transaction changing status. Starting frees only pending capacity. Cancellation, expiry, completion and voiding free all applicable slots.
- **Open:** Persist a five-minute expiry on creation, creator connection, confirmed heartbeat or last disconnect. After restart assume nobody is present. Check expiry before refreshing or joining. Require a live creator connection to join.
- **Waiting:** Persist `joined at + 1 minute` when awarding the seat. Start only with both players present strictly before that deadline. After restart both must reconnect. Never extend the deadline.

**Starting a match.** Run the same start check after join and after every arrival that could complete a pair. When both seats are present, schedule one start attempt for the waiting game. Generate the candidate colors and starting position on the server, inspect it outside the writer, then recheck status, seats, presence and deadline using the start transaction’s time sample. Discard the candidate if a precondition changed. Cancellation, expiry and competing starts use the same ordering. Only the committed draw is visible. If a worker is unavailable, retry within the original waiting period; a game that never starts expires without a result.

Use the standard starting FEN from [the UI constants](chess-ui/src/utils/consts.ts#L23-L25) as a shared fixture. Remove the extra trailing `1` on the white back rank of [the engine’s `StartFEN`](engine/uci.cpp#L49) before enforcing ten files per rank. Match [Royal 960 generation](chess-ui/src/utils/variants.ts): draw the two back ranks independently, place the king between rooks, use opposite-colored bishops and reserve odd zero-based files for the queen and princess. Fill the remaining files with the prince and two knights. Inject the random source in tests. Store the actual FEN and assigned colors; no reconnect, command retry or replay may redraw them.

### Identity and access

Enforce unique aliases in SQLite and retry collisions. Use internal IDs for seats and sessions. Resolve a whitelisted alias to its ID at creation and check that ID on join.

Store passwords as salted Argon2id hashes. Use opaque session tokens in secure, HTTP-only, same-site cookies. Check the request origin. Anonymous sockets are read-only. Rate-limit sign-in attempts, game creation and chat.

Define a server-owned alias alphabet, length and canonical comparison before generating the first account. Use the same canonical lookup for sign-in, whitelist and archive filters. Generate opaque tokens with the operating system random source and store only token digests. Bound concurrent password operations; perform hashing or verification outside the writer, then recheck the account, password version, attempt and session bindings at commit. Recheck that a guest is still unregistered. Reject an expired session on use even if the cleanup job has not run.

Authenticate HTTP and socket operations through the same session lookup. Accept forwarded addresses only from the configured local proxy. Validate the expected origin on browser mutations and upgrades. Keep public game, player-only and chat encoders separate. Escape chat as plain text, count Unicode code points consistently, enforce the limit on the server and make mute suppress display and notifications. Do not include private content in lobby updates, snapshots for spectators or diagnostic traces.

#### Session changes

For **guest creation, registration and sign-in**, confirm the browser has the new cookie before changing any account or revoking the current session. Serialize session changes across tabs with a same-origin Web Lock.

1. **Prepare.** On explicit request, set a fresh, inactive token in a long-lived `__Host-` cookie with a unique name for this attempt. Leave the current cookie untouched. Return a non-secret attempt ID. Bind the attempt to the requested operation and current session (or anonymous state) for five minutes. It grants no access.
2. **Activate.** POST the attempt ID and any required credentials. Require the matching cookie. In one SQLite transaction, recheck that the attempt is unused, unexpired and bound to the current session. Check quotas for any new account, apply the authorized account change, activate the token and revoke the previous session. Failure leaves the current identity intact. Registration keeps the guest’s account and seats. Signing into another alias transfers no seats. Only the active cookie authenticates requests. No further `Set-Cookie` is needed for access.
3. **Recover.** If preparation fails before cookie delivery, start again safely. After an uncertain activation or reload, use the same browser lock and an HTTPS POST to cancel any still-pending attempts presented by the browser and report the current identity without exposing tokens. Serialize this with activation: either the change committed or a late activation must fail. Reconcile before starting another change. Clear inactive cookies by their unique names. Never repeat account creation to discover the outcome.

**Sign-out** revokes the specified current session and clears its cookie. Retrying sign-out for an already revoked session cannot revoke a later session.

- Serialize revocation with [receipt writes](#timed-actions) through the same SQLite writer. If revocation commits first, reject the queued command even if the replacement session belongs to the same account. If the receipt commits first, resolve it in order for the original account without rechecking the session.
- Atomically revoke the replaced session, its reconnect handles and outstanding admission tickets. Release its reservations, invalidate all its sockets across tabs, discard queued private messages and close the sockets. Check session validity and seat access when delivering private data. Other independent device sessions are unaffected.
- Notify sibling tabs through `BroadcastChannel` without sending credentials. On a session change, revocation or return from the background, recheck the session over HTTPS. On any session replacement, even registration under the same alias, clear private state, discard old responses and unsent actions, close any obsolete socket, and resubscribe with the current cookie. Enable controls only after a fresh snapshot. The server enforces revocation even if a tab misses the notification.

### Release procedure

1. **Build locally.** Run the [acceptance checks](#checks-by-milestone) against a clean native build, then a clean threaded WASM build with the Emscripten version pinned in [deploy.yml](.github/workflows/deploy.yml). Copy the browser artifacts into `chess-ui/public/engine/` before `pnpm build`. Build the Go service and native worker for the host architecture with the same commit SHA. Verify the worker handshake from the packaged service.
2. **Prepare the host.** Provide a systemd unit, a dedicated unprivileged service account, a writable state directory for SQLite and its WAL files, and read-only executable paths. Configure a loopback listener, expected public origin, database path, worker path and build ID. Require synchronized time before startup. Keep secrets and the database out of the web root and both `rsync` destinations.
3. **Reconcile the proxy configuration.** The checked-in [Caddyfile](Caddyfile) imports [the site block](deploy/chess.conf) for both `royalchess100.com` and `www.royalchess100.com`, rooted at `/var/www/chess/`. Each origin retains its own local saves and cookies. Install just the site block on `air`, where `/etc/caddy/Caddyfile` provides `common`. Validate the matching site block locally, including WebSocket upgrades, isolation headers, SPA rewrites, index revalidation and asset 404s. For local browser tests route API and socket traffic to Go through Caddy or [Vite](chess-ui/vite.config.mts).
4. **Rehearse an upgrade.** Seed a temporary database using the previous release. Include open, waiting, running, pending-choice, under-review, finished and void games, unresolved commands and a revoked session. Save a copy, run migrations twice, and restart through the actual service entry point. Verify readiness only after migration, time synchronization, worker checks and recovery. An unknown schema version or failed migration must leave play unavailable with a useful diagnostic.
5. **Deploy and observe.** Extend the existing serialized workflow with the builds, sync and restart above. Check readiness on loopback and smoke-test public routes without creating accounts. Record build ID, schema version, recovery duration, queue depth, worker replacements, busy responses, review count and deadline settlement delays. Correlate errors by game, sequence and worker generation. Never log passwords, cookie values, admission material or private messages.
6. **Handle a failed release.** Stop admissions on storage or startup failure. Preserve the latest database and logs. Revert executables only when the old release can read the committed schema, positions and receipts; otherwise deploy a compatible correction. Follow the [database restore policy](#consistency-and-recovery) before reopening a restored copy. Recheck revoked sessions and known finished results.

### Checks by milestone

Keep automated checks local as specified above. Use the current `pnpm test`, `pnpm test:coverage` and `pnpm build` commands in `chess-ui/`. Keep Node tests independent of a browser or compiled worker. Add separate native fixture and sanitizer targets, a browser suite using a real threaded build, and `go test ./...` plus `go test -race ./...` in `server/`. Run browser scenarios against an isolated service and temporary database with separate browser contexts for independent accounts. Use deterministic barriers and injected clocks for races; reserve actual process kills and Linux timers for integration tests.

#### 1. Board rules

**Complete.** `make -C engine -j8 rules-test` and, after copying the Emscripten 7.0.3 build, `CHROMIUM=/usr/bin/chromium pnpm exec playwright test rules` in `chess-ui/` passed on the same 61 requests. Native mode is `engine/royal100 --rules`. Use `rules <JSON>` for the browser adapter. A successful `replay` stages its history; `install` names the verified request ID. The offline controller switch depends on stages 2–4; do not deploy intermediate engine commits.

- Compare native and WebAssembly results against the [coronation fixtures](chess-ui/test/data/coronation-rules.json). Check legality, decisions, boards, replies and undo. Replacing the blocker on `a4` must leave the queen on `a8`.
- Test 99 and 100 half-moves, including mate with and without check, stalemate and legal moves remaining. Repetition alone must allow play.
- Require identical standard starting boards for the UI, UCI `startpos`, WASM and native worker. Round-trip each board through the codec. Compare an incremental branch with a fresh import, including mandatory king capture, a pawn capturing a queen on promotion, Royal 960 castling and en passant after a three-square advance. Reject inconsistent pending context, invalid ranks and incomplete promotions without mutating the input.

#### 2. Computer search

**Complete.** Native and threaded Chromium searches passed `browser/search.mjs`, including `accept a9j9`, filtered choices, internal choice, immediate mate, interruption, repetition and MultiPV. `make -C engine -j12 rules-asan` covers branch undo and the synthetic PV capacity check; `make -C engine -j12 search-tsan` runs the two-thread search suite. Both sanitizer builds passed locally. Rebuild `worker` after sanitizer runs. `pnpm test`: 75 passed.

- Run the same fixtures through real search. Cover both choices at depth zero and positive depth. When both lose, expect a choice, mate and no reply. Run two threads taking opposite choices; undo, interrupt and check root isolation and history. Run the native test under ThreadSanitizer.
- At positive depth restrict the one-block root to `accept`. Assert the resolved child is non-root at ply zero, sees `a9j9`, and returns `accept a9j9` in the PV. With only `decline`, expect mate and no reply. With both enabled expect `accept`. Repeat from the position **before** `j2j8` to test an internal choice and unchanged mate distance. Check ordinary root filtering and MultiPV separately.
- Test a PV at its capacity with a synthetic pending root followed by alternating moves and choices. Verify the final action, length and bounds under AddressSanitizer. Interrupt each branch while copying a line; no sibling reply may leak into the fallback.

#### 3. Offline turns

**Complete for in-memory play.** `pnpm test` (77 passed), `pnpm build`, and `CHROMIUM=/usr/bin/chromium pnpm exec playwright test` passed, including a blocked synchronous worker and explicit recovery. The initial benchmark measured median depth / Mnps of 17 / 1.81, 15 / 1.79, 16.5 / 3.32 and 20 / 3.51 in table order using the last reported iteration. See [stage 11](#11-release-rehearsal) for the investigation and completed-depth measurements.

- Exercise human, computer and automatic games through `Game`. Check both terminal choices, a nonterminal answer and a forced king capture. A terminal answer must never dispatch a reply search.
- Replace the [late-validation timeout expectation](chess-ui/test/game.test.ts#L868-L886). Submit a legal move with 100 ms left, delay validation 150 ms and fire the stale timer. With a 10-second increment expect the move committed, 10,100 ms left and the opponent’s clock starting only when the board is ready. Repeat for a computer move, a fallback and a promotion completed before flag fall. A promotion still awaiting a piece at the deadline loses on the original board. Test submission exactly at expiry and rejection after expiry; neither earns an increment.
- In the one-block fixture, answer with 25 ms left and delay validation 500 ms. Fire the stale timer. Decline ends in mate; accept leaves exactly 25 ms for `a9j9`. Test rejection, exact flag fall and a single capture increment.
- Extend [the replacement-worker test](chess-ui/test/engine.test.ts#L207-L234). Stall for 5 seconds, succeed on the second worker with 100 ms at submission, and expect exactly one increment from that original balance. Repeat with a failed factory, missing `readyok`, stalled replay, malformed response and valid rejection. A rules rejection makes no retry.
- Stall both attempts with 12 seconds left. At 10 seconds expect two attempts, no action or increment, a settled caller, the warning and 2 seconds still ticking. Repeat with 100 ms left: expect timeout on the original board. An unanswered choice stays unanswered. In untimed play expect recovery controls and no timeout. Inject a late success, delay the watchdog task past the cutoff, and confirm neither can change the result.
- Manually retry while time runs out, then with ample time. Verify no duplicate submission, stale queue execution or automatic retry loop. Cancel during worker startup and between attempts. In a real browser block the worker’s synchronous command handler and confirm the UI remains responsive, the watchdog fires and its search threads are retired.
- Repeat the one-block fixture with ample game time, a fake monotonic clock and a 1,000 ms search budget. Spend 600 ms choosing to crown and 50 ms applying it and queuing the reply. Expect `movetime 350`. After 999.5 ms, 1,000 ms or an overrun, expect `a9j9` without a second `go`, even with no usable principal variation. Give the next turn a fresh budget.
- Repeat the [threaded benchmark](#threaded-webassembly-search-benchmark) with release settings and the real browser adapter.

#### 4. Offline saves

**Complete.** `pnpm test:coverage`, `pnpm build` and the Chromium Playwright suite passed. `browser/offline.spec.mjs` runs all four legacy save fixtures through migration and reload with the real threaded worker, tests undo after reconverging history and restores an unanswered capture before declining. The checkpoint's `position` is the base board. Stage 11 also holds a real IndexedDB transaction across an in-app exit, verifies the board stays mounted, then reloads the pending choice and compares summary and snapshot clocks. Abrupt browser termination remains best effort.

- Reload a checkpoint taken during ordinary move validation. Expect the original position and history, no increment and the mover’s clock resuming from the submission balance. Repeat after successful validation and verify the new board, one increment and the correct running clock.
- Reload after validation exhaustion and after a failed manual retry. The last confirmed board and charged balances must survive without a phantom move, increment or serialized warning. Reopen a finished timeout without starting a worker search.
- Stall validation at 25 ms and delay the IndexedDB commit. Leave the board in-app. Verify navigation waits for commit, then reload the save. Expect the unanswered capture, the deciding clock running from 25 ms and the prompt or computer search restored. Complete the abandoned validation late. Verify it changes neither game nor save and the capture earns only one increment.
- Cancel a decline during validation, fail the exit save and choose to stay. Verify the old worker terminates. Accept on the restored board and inject the old worker’s queued decline reply while the new worker validates. The game must wait for the new reply, then save only the acceptance with the correct balance and a single capture increment.
- Separately, commit the unanswered capture at 100 ms, submit the answer at 25 ms and interrupt the new write before commit. Reload without an in-app exit. Expect the saved summary and board to agree and the deciding clock to resume from 100 ms. Repeat after the 25 ms checkpoint commits but before validation finishes: expect 25 ms and the unanswered capture.
- From the [knight fixture](chess-ui/test/data/reconverging-history.royal100) starting board, repeat `b1c3 b10c8 c3b1 c8b10` twice. Require a legal `bestmove` at depth 2. Compare single-thread repetition history and scores after reload, undo and worker replacement.
- Migrate that fixture to version 2 and reload. Display four moves but search from ply 3 with `c8b10`. Undo to ply 2 and round-trip again. Expect the ply-1 base (`a3`) and `b10c8` only.
- Migrate the [suppressed crown](chess-ui/test/data/suppressed-coronation.royal100) and reload. Legacy `Qh4a4` and `h4a4` both leave a princess on `a8`. Expect two displayed moves, no decision or prompt and a ply-2 base with an empty suffix. Reject the same omission in a new capture or inside the verified suffix.
- For that live game, verify [`Game.canUndo(1)`](chess-ui/src/game/game.ts#L189-L202) stays false. Separately call the checkpoint reconstruction routine directly with only ply 1 retained. Save and reload before the computer answers. Expect Black’s `pending` choice with `b2b8` context.
- In the [stale-right save](chess-ui/test/data/stale-coronation-right.royal100), `b2b8` removes Black’s princess. Clear `s` from that ply onward. After `j10j9 b8c8`, Black must search ordinary king moves with no choice or capture context. Verify reload, both colors, a surviving princess and no mutation of the source.
- Separately check the [timeout repair](chess-ui/test/data/coronation-timeout.royal100), [false stalemate](chess-ui/test/game.test.ts) and ordinary results. Only the broken timeout reopens play. Check both players’ balances and prompts across saves, resignation, timeout and undo before and after a choice.

#### 5. Match controller

**Complete.** `make -C engine -j8 worker` followed by `go test ./...` in `server/` passed. `internal/match` exercises receipt ordering, draws, resignation, timeouts, both coronation answers, native worker interchange and mismatched builds. Native tests expect the default `local` build ID.

- Finish scripted games by mate, stalemate, half-move draw, agreement, resignation and timeout. Check exact balances, increments, active side, revisions, offer lifetime and recorded frames after each transition. Test late promotion, unanswered coronation, a nonterminal choice and a terminal answer.
- Interleave two games on both native workers, moving each pending choice to the other worker. Compare with single-worker results. Reject an incompatible handshake and a reply from a retired worker generation.
- Exercise both colors, all time controls, a move one microsecond before expiry, equality, illegal moves, guessed revisions and a fresh command at clock start. Verify a correspondence increment and a deadline beyond 32-bit milliseconds.

#### 6. Durability and recovery

**Implemented, schema 1.** `go test ./...` exercises actual subprocess kills during receipt rollback, after receipt commit, after two queued receipts and after resolution before publication. The Linux timer test settles a game without traffic. Game state and frames use JSON in SQLite with indexed status, deadlines, receipts and result columns. Stage 11 adds clock rollback across two restarts, three worker failures, retry just before review expiry and void at equality.

- Stall writes across flag fall and crash before receipt commit, during validation and before notification. Check rollback, lost acknowledgments and timely moves after rejection. Reject guessed future revisions, including equal timestamps. Accept a fresh receipt at `startedAt`.
- Queue resignation behind a move and draw acceptance behind coronation. A receipt at `10:00:04` must leave a clock starting at `10:00:05` with its opening balance. Race tabs on moves, declines and replaced offers.
- Repeat both cases with a crash after both receipts commit. Step UTC backward and resolve the first action at `10:00:01` with 2 seconds on the new clock. Restart again before resolving the queued receipt stamped `10:00:04`. Despite the `10:00:03` deadline, expect resignation or draw acceptance with exactly 2 seconds left. In a separate run, a fresh resignation at `10:00:03` loses to timeout.
- Start a 30-second clock at `10:00:05` and recover at `10:00:01`. Expect a live deadline of `10:00:31`, unchanged on another restart at `10:00:02`. At that instant, submit a fresh legal move and a nonterminal coronation choice in separate runs. Both must count, leaving 29 seconds plus the increment for the move only. Reject a guessed revision queued before the clock started.
- Verify startup waits for chrony. Test repeated restarts before, at and after a saved deadline. Downtime counts once against a running clock.
- With 30 seconds left, suspend for 40 seconds without client or worker traffic. On resume expect the timer to settle flag fall immediately and exactly once. Repeat with a timely pending move: resolve it first. Check simultaneous lobby and review expiry and rearming after a deadline changes.
- Start 10+10 at `10:00:00`. Commit White’s move receipt at `10:00:04`, crash before validation and start Black’s clock at `11:00:04` after recovery. For a legal move expect White **606 s**, Black **600 s**, deadline `11:10:04`. Restart again at `11:00:09` and expect **606 s / 595 s**. Repeat with an illegal move: White flagged at `10:10:00`, Black retains **600 s**.
- Use small test limits and a fake clock. Retry before and after cleanup, seat release and restart. Prune rejected outcomes without losing pending commands or history. An expired create or resignation must never run again. Check receipt limits and failed writes.
- Send a move just before rotation and acquire the write lock just after it. Expect one move and one increment. Accept unseen previous-window IDs at `+9.999 s`, reject them at `+10 s`, and reject them immediately after restart. Retry an existing ID in all three cases. Verify cleanup retains the first outcome in a window through the overlap, and that a move arriving at flag fall during the overlap still loses.
- Fill the lobby allowance with rejected joins targeting a running game, exhaust the mover’s own lobby allowance and fill the 20 shared writer slots. Verify an unseated playing request uses no playing capacity and a timely seated move can still enter the writer and commit. Recheck the independent limits after restart.
- With reduced receipt limits, fill the shared lobby pool and one game’s playing allowance. Expect `busy` for new commands at those limits. Play a legal move in a quiet game and retry it after restart. Expect one move and one increment. Fill just one seat’s allowance and verify the other seat can still play. Reclaim expired slots on admission before the next cleanup pass.
- Stall one worker while a second game progresses. Hold the write lock across a deadline: a wait under 50 ms can produce a late receipt; exceeding the limit returns `busy` without a later write. Verify queue reservations and rollback.
- Refuse a mismatched worker. With two matching workers, stall one game while a new game progresses. Test three repeated failures, review expiry and a late response. Verify an overdue clock waiting on a receipt does not spin the timer or delay a second game.
- Simulate an engine bug fix that detects missed mate or stalemate on a running board. Restart past the deadline with and without a pending receipt. Expect one board result, unchanged recorded balances and no timeout. On a playable board, reject a newly illegal pending move and show the corrected legal actions. Preserve a pending coronation and leave finished replays unchanged.

#### 7. Accounts and lobby

**Implemented.** `go test ./...` and `go test -race ./...` passed, including simulated memberships, concurrent joins, a single start frame, capacity, whitelist, missing attempt cookie and registration preserving the account. Aliases are ten uppercase RFC 4648 base32 characters, with case-insensitive lookup. HTTP cookie delivery and cross-tab behavior depend on stages 8–9.

- Race two tabs for the last seat and game slot. Verify allocation limits, creator presence and waiting expiry across restarts. Disconnected correspondence games still count.
- Use simulated board memberships before the socket layer exists. Race the delayed initial inspection with cancel, disconnect, expiry and another start attempt. Commit only one set of colors, board and clock, strictly before the waiting deadline. Verify Royal 960 fixtures and whitelist enforcement.
- Drop each lobby acknowledgment after commit. Retry create after restart, join after play starts and cancel after seat release. Expect the original game ID, seat and confirmation with no duplicate effects. Race identical IDs, reuse one with changed input, and roll back before commit. Retry a rejected join after the seat opens and expect the original rejection.
- For guest creation, registration with and without a guest account, and sign-in, drop the prepare response before `Set-Cookie` reaches the browser. Verify no account, quota or active session change. Retry, drop the activation response after commit, restart and reload. Recover the committed alias and seats, count each new account once and reject the old cookie alone. Race recovery against delayed activation and verify a canceled attempt cannot take effect.
- Pause a legal move after reservation. Commit sign-out first, then resume admission: expect no receipt, worker call or leaked slot. Repeat with same-account session replacement. Reverse the order: commit the receipt, revoke before validation, then resolve exactly once for the original account. A retry from another valid session for that account returns the saved outcome.

#### 8. Connections and presence

**Implemented.** `go test -race ./...`, `pnpm test`, and `CHROMIUM=/usr/bin/chromium pnpm exec playwright test protocol` passed. Playwright starts an isolated Go service on port 14190 and Vite on 4190. Its browser client replaces a socket and switches between two games; only the second board retains presence. API version 1 uses `X-Royal100-Version`. Stage 11 exercises 512 seated accounts and 96 shared sockets together. Transfer failure boundaries have not all been fault-injected.

- Register a guest, switch aliases and sign out with two tabs open. Try the revoked sockets and reconnect handles, including a tab that missed the broadcast. Check seat ownership, private data isolation and an unaffected session on another device.
- In a browser verify HTTPS admission honors `Retry-After` on 429 and 503 and stops on `reload_required` before opening a socket. Test expired, replayed, superseded and revoked tickets, a network change, failed upgrades, heartbeats and slot release.
- Fill the shared pool and network quotas, then disconnect a player in a running 5+0 game and lose both handles. Reconnect on the reserved slot, switch games and play before flag fall. Repeat after restart with all 256 games occupied by distinct pairs: all 512 accounts can connect once. Check the eight-slot account cap, the separate reserved rate limit and release on the last game ending.
- With shared capacity full and the reserved socket still open on another device, require explicit takeover. Fail the upgrade, then succeed. Verify uninterrupted access until transfer, fresh private state, no automatic takeover loop and continued sign-in on the old device. Race transfer with revocation and losing the last seat.
- Replace a half-open socket at the eight-connection limit during the one-minute start window. Drop the first snapshot after transfer commits and leave that socket half-open. Retry with both handles before heartbeat expiry. Require one uninterrupted presence, eight slots and a fresh snapshot before the start deadline. Repeat with failure before transfer. Reject the stale handle alone and ignore late messages and closes from both replaced sockets.
- Put the incumbent on waiting board A. Replace its only connection targeting B, then connect the other player to A. A must not start; only B may gain presence. Repeat targeting lobby: neither board gains presence. With a second tab still on A or a same-board takeover, A must start once when the opponent arrives before expiry. Check that the last creator leaving an open board starts exactly one expiry. A spectator switching boards must never affect start or expiry.
- Reserve A, confirm B or a different generation, omit confirmation, or let the ticket expire. Each must leave the incumbent, handles, memberships and deadlines intact. Race navigation with transfer, an ending target, a failed database write and a stale close. Verify the surviving socket receives only its own target and private data.
- Commit during subscription and reconnect. Expect the revision exactly once without further traffic. Test gaps, out-of-order view acknowledgments and slow consumers.
- Sign out with a timely correspondence move pending, then restart. Resolve the receipt once using its original timestamp. Reject the revoked cookie and reconnect handle. Verify that an independent guest session still works and archived games and results are unchanged.
- Test compatible reconnects and `reload_required` on incompatible API and admission requests before any side effect.

#### 9. Browser play and replays

**Implemented.** `CHROMIUM=/usr/bin/chromium pnpm exec playwright test online` passed against a temporary database through Vite: two signed-in guest contexts, reload, timed moves, draw agreement, an anonymous observer, replay navigation and archive lookup. No engine asset requests or spectator cookies. `pnpm test:coverage` and `pnpm build` passed. Stage 11 also exercises the promotion dialog and a terminal coronation through Caddy.

- With two player contexts and an anonymous viewer, create, join, start, play, offer a draw, resolve a coronation and finish. Verify player orientation, promotion input, My games, clocks, keyboard controls and both locales. Spectators cannot submit moves or see hints, scores or private data.
- Visit and reload live and finished links through Caddy without engine files, WASM checks or anonymous account writes. Missing assets must return 404. Test a game ending between HTTP lookup and socket transfer. Navigate A → B → back during a delayed fetch, admission and promotion dialog; ignore obsolete responses.
- Drop a move acknowledgment, reconnect on a different device and reconcile the committed board. Verify one increment and one history entry. Race a stale game update against a newer snapshot. Check visible clocks after returning from a background tab and authoritative timeout settlement.
- Search the archive by either alias and page through tied finish timestamps. Verify every recorded board, decision and terminal reason without a rules worker, including an unanswered choice and an ending without a board change. Void games remain available only by link.

#### 10. Chat and standings

**Implemented.** `go test ./...` and `go test -race ./...` passed. Tests reopen SQLite with 153 messages, pause delivery across new commits, check acknowledgments, spectator and revoked access, deletion on timeout and void, and top-ten ties. The limit is 30 messages per account per rolling minute and 500 Unicode code points per message. `pnpm test:coverage`, `pnpm build` and `CHROMIUM=/usr/bin/chromium pnpm exec playwright test online` passed, including literal markup, mute across reload, reconnect, spectator isolation and a draw leaving the leaderboard empty. Mute is local to the tab, session and game.

- Send chat, reconnect, then restart the service and reconnect again. Only the two players recover the committed messages in order. Verify revocation stops access. Finish or void the game, restart and confirm the messages are absent from SQLite and the replay.
- Reconnect with more missed messages than the socket buffer can hold. Pause after one page, commit messages during catch-up and race another commit with the switch to live delivery. Expect each sequence once, in order, while the board continues updating. Interrupt a page and reconnect, then revoke access or end the game mid-page and verify delivery stops.
- Check the top ten, alphabetical ties, repeated opponents, immediate resignations, timeouts and correspondence games. Count each win once across retries and restarts. Draws and void games contribute nothing.
- Verify mute, Unicode length boundaries, plain-text rendering, throttling and separation from public responses. Switch boards mid-delivery and confirm neither chat history nor cursors cross games, accounts or sessions.

#### 11. Release rehearsal

**Local rehearsal complete (2026-12-26).** [Packaging](deploy/package.sh), [systemd unit](deploy/royal100.service), [host preparation](deploy/install.sh), [proxy](deploy/chess.conf) and [workflow](.github/workflows/deploy.yml) are checked in. The deployed predecessor `4e48990` has no online database. [The rehearsal](chess-ui/browser/release.spec.mjs) seeds schema 1 from `ce18db2` with the stage 1 coronation fixtures and takes a copy before startup. Local candidate binaries shared the build ID `ce18db2cb3fa2a5a2ecf6b28227762f08285b7bc` (the parent at packaging time); CI stamps the pushed SHA.

- Native: `make -C engine -B -sj10 rules-test`, `node chess-ui/browser/search.mjs`, `make -C engine -sj12 rules-asan`, `make -C engine -sj12 search-tsan`, then `make -C engine -sj12 worker`. WASM: Emscripten 7.0.3, `make -B -sj6 all ARCH=wasm` in `engine/`, then copy `royal100.js` and `royal100.wasm` into `chess-ui/public/engine/`.
- In `server/`: `go test -count=1 ./...`, `go test -race -count=1 ./...` and `go vet ./...` passed. `TestFullHost` recovers 256 correspondence games with a scripted inspector, opens all 608 real WebSockets, then verifies resignation and the final lobby update. Public listing bytes are shared across subscribers. SQLite query plans on 10,000 results used `winners`, `archive` and `account_games`.
- In `chess-ui/`: `pnpm test` and `pnpm test:coverage` (78 passed), `pnpm build`, `zstd -qrk16 build` and `CHROMIUM=/usr/bin/chromium pnpm exec playwright test` (11 passed; benchmark and release run separately). From the root run `bash deploy/package.sh`, then in `chess-ui/` run `REHEARSE=1 CHROMIUM=/usr/bin/chromium pnpm exec playwright test release`. Requires Node 26, Caddy, OpenSSL, Go, local git history and free ports 14200, 14201 and 16810.
- The rehearsal uses a temporary TLS certificate, a controlled `chronyc` substitute and the actual service entry point. It checks startup refusal on unsynchronized time, mismatched executables, unknown schema and migration rollback. It starts three times, recovers a review receipt, verifies revoked access, reconnects chat, ends a game by coronation, restores a pending promotion capture, checks an incompatible client and replays an unchanged archive. With Go stopped, Chromium loads a local save and starts an embedded desktop game. The systemd unit was verified locally with the packaged executable path substituted.
- `BENCH=1 CHROMIUM=/usr/bin/chromium pnpm exec playwright test benchmark` measured **17 / 1.90, 14.5 / 1.90, 15 / 3.64, 19.5 / 4.25** (completed depth / Mnps in table order). Native `perf record` attributed 24–30% of samples on the two pending positions to `legal` and `attackers_to`. Cache the compulsory king attack test per position, avoid redundant king safety checks and probe one rook ray when no simple pawn push succeeds. Search now reports the main thread’s completed depth and aggregate exit counters; the harness includes any reply within the turn budget. All four medians are inside the investigation thresholds.

**First production deployment:** `air` runs Ubuntu 24.04 x86_64. Read-only checks confirmed `chronyc waitsync 1` works as `chess` and the host’s Caddy 2.6.2 accepts the site configuration. Before pushing `master`, install the files from `deploy/` together on `air` and run `sudo bash install.sh` there once. This creates the `royal100` service account and directories, installs the unit, grants `chess` only the exact restart command, validates the Caddy configuration and backs up the old site outside `conf.d`. The workflow then delivers both executables, restarts, checks `/ready` privately, publishes the browser build and checks the public site. Preserve `/var/lib/royal100` during upgrades. A rollback to the offline-only site requires keeping the service database intact; follow [restore policy](#consistency-and-recovery) if replacing the database. Production setup, workflow execution and public smoke tests are separate from this rehearsal.

- Run the [release procedure](#release-procedure) against a disposable host configuration and the actual packaged artifacts. Verify protected data paths, startup ordering, service readiness and proxy routes. Rehearse a failed migration and mismatched binary pair without losing the last confirmed database.
- Restart with both compatible and incompatible browser tabs. Verify fresh snapshots or a reload prompt as appropriate. Finish one pending game and replay a previously finished one. Check that offline setup, save import, threaded search and desktop launch still work with the Go service stopped.
- Record test commands, builds, fixture revisions, benchmark results, database schema version and any unresolved release blockers with the candidate.

### Threaded WebAssembly search benchmark

Compare `hasLegalMove()` with full legal generation on every correctness fixture and on positions sampled during play. Require identical answers, especially on mandatory captures, pins, checks and both resolved coronation branches. Benchmark the actual release build again after implementing separate choices. Include both choice search and any reply search within the same turn budget.

The initial experiment used three temporary builds of `4e48990`: current static evaluation, full legal generation at depth zero, and the early-exit probe above. Each experimental leaf check scored mate or stalemate before testing the half-move limit. All builds retained the current combined coronation search. This isolates the leaf change; separate coronation search still needs measurement.

Headless Chromium 159, Emscripten 7.0.3, Ryzen 7 7700, two search threads. After a warm-up for each build and position, rotate build order for six runs each at `go movetime 1000`. Record the main thread’s **completed** depth and total nodes per second at search exit. Cells show median depth in plies / median millions of nodes per second.

| Position | Current | Full list | Early exit |
| --- | ---: | ---: | ---: |
| Standard start | 16.5 / 1.92 | 16 / 1.35 | 16 / 1.90 |
| [Timeout save](chess-ui/test/data/coronation-timeout.royal100), after ply 20 | 14.5 / 1.90 | 13.5 / 1.30 | 14.5 / 1.88 |
| Same save, after ply 54 plus `j1c1` | 15 / 3.65 | 14.5 / 1.81 | 16 / 3.50 |
| [One-block coronation](chess-ui/test/data/coronation-rules.json), after `j2j8` with princess on `a9` | 19 / 4.44 | 19 / 2.57 | 19 / 4.08 |

Full generation reduced median throughput by 30–50%; early exit reduced it by 1–8%. Depth varies between runs. Repeat and investigate a median loss of at least one completed ply or more than 10% throughput on any position before release.
