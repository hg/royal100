# Inherited engine bugs fixed

This is a partial list of fixes in the new engine for bugs reproduced in the original C++ engine archived in `engine-cpp`:

| Commit | Bug | Description |
| --- | --- | --- |
| `938e521` | Royal 960 position keys | The C++ engine gave positions the same key when the board was identical but a different rook held the castling right. Rust includes the designated rook’s file in the key. |
| `938e521` | Stale replay installs | If a new replay failed FEN validation, the C++ worker could still install the previous staged replay. Rust clears the staged replay before validating a new one. |
| `938e521` | UCI search input validation | A `searchmoves` list containing both legal and invalid entries silently ignored the invalid ones, and a limit such as `depth 2junk` was accepted as `depth 2`. Rust rejects both requests. |
| `938e521` | Interrupted MultiPV search | The C++ engine could publish an unfinished ranking and return a different move from the best move at the last completed depth. Rust publishes and retains complete iterations. |
| `938e521` | Pondering after search completes | A completed ponder search kept a CPU core busy while waiting for `stop` or `ponderhit`. Rust waits for input without spinning. |
| `938e521` | Thread-pool resize failures | Resizing while pondering could block UCI command processing, and a failed allocation could abort the engine. Rust rejects resizes during active search and keeps the existing pool if an idle resize fails. |
| `938e521` | Depth-zero perft | `go perft 0` started a normal search instead of counting the root as one node. |
| `938e521` | Spurious tablebase hit counts | The C++ engine counted every root move as a tablebase hit, reporting `tbhits 34` from the starting position even though no table was probed. Rust omits the misleading counter. |
| `7d8feeb` | Position flipping | The C++ `flip` debug command could lose coronation rights and the en passant opportunity. Rust mirrors both along with the board. |
| `a86d3dc` | Royal 960 castling safety | Moving the rook could expose the king’s destination to attack, even when the king stayed put. Castling now checks the destination with both pieces on their final squares. |
| `fbcf59e` | Royal-wall pins | Friendly royals could pin their own king’s wall blockers, and flank blockers could be barred from capturing the attacking royal. Only enemy royals can cause these pins, and a capture is allowed if the resulting position leaves the king safe. |
| `4b6ef2d` | Kingside castling shelter | Evaluation estimated pawn shelter on the g-file even though the king lands on the h-file. It now uses the actual landing square. |
| `534318e` | Shared-wall checks | Double or triple check was treated as requiring a king move. A single interposition is now allowed when it blocks every checker. |
| `6f69b80` | Static exchange evaluation | The initial pin information could rule out legal recaptures or count an illegal recapture that opened a royal wall. The engine now checks king safety on the board as it changes during the exchange. |
| `450dfc6` | King capture and succession | The engine could reject a compulsory king capture because it still counted the successor’s two-square prince attacks. It now uses the successor’s shorter king range after the capture. |
| `5fc5c01` | Compulsory captures in search | At the search horizon the engine could score the position before a forced king capture or miss a winning underpromotion. It now searches those captures with all promotion choices. |
| `5fc5c01` | Quiet escapes with both princes alive | With formal check suppressed, search could prune quiet moves that saved an attacked king. It now preserves those replies at positive depth. |
| `7dcb37d` | Royal recaptures in static exchange evaluation | The engine treated a prince or princess like a king and discounted a recapture on a defended square. It now accounts for the royal’s material value and any further captures through the vacated square. |
| `71119a6` | Minor-piece outposts | The engine rewarded White’s outposts on ranks 4–6 and Black’s on ranks 3–5. On the 10×10 board the corresponding ranks for Black are 5–7. |
| `e136bc3` | Opening space | Black’s space bonus counted ranks 5–7, giving Black more space in the symmetric starting position. It now counts ranks 7–9, mirroring White’s ranks 2–4. |
| `be48327` | Pawn-push threats | Evaluation missed triple pushes and doubles from the third rank, and credited Black with a double from its fourth rank. It now uses the move generator’s push distances and blockers. |
| `493fdc7` | Black king shelter on the a-file | Subtracting one from a pawn’s square index shifted a-file pawns to the previous rank. The engine now scores identical shields and pawn storms equally on both wings. |
| `cc0bdf9` | Search retries in a played cycle | A wider search window could shorten the horizon enough to hide an escape from a repetition. In the queen-shuffle replay, C++ retried depth 12 at depths 11, 10 and 9. Rust keeps the full depth at repeated roots. |
| `8684e29` | Compounding search depth reductions | Each successive fail-high shortened the retry again. After `d10d8` in game 400, C++ retried depth 8 as low as depth 3. Outside table-probe range, Rust limits the reduction to one ply. |
| `7f37d26` | Trapped rooks | With three squares of mobility, a rook trapped on j1 by a king on f1 was penalized, but its mirror on a1 with a king on e1 was not. Rust divides the board between e and f. |
| `5aee2df` | Direct attacks after promotion | A pawn’s old square could hide the promoted piece’s attack back down the file or diagonal. With both princes alive, this let a player attack the opposing king directly while leaving their own king under attack. |
| `24c1baf` | Lost pawn pushes in search | A triple push or a double from the third rank saved as a killer move could be skipped as a refutation and then discarded as a duplicate. In two pawn races this removed the only winning move. Rust keeps these pushes in the quiet list. |
| `7901968` | Promotion during an exchange | The C++ exchange evaluator counted `Nxb1` against a rook as profitable even though `cxb1=Q` won material for Black. Rust checks for legal promotion recaptures before ending the exchange, including on later plies. |
| `59ffb89` | Mobility on open lines | The C++ mobility bonus dropped to zero above 13 squares for a bishop or 14 for a rook. Both can reach four more squares on this board. Rust keeps each piece’s last tuned bonus. |
| `ab1b30e` | Replaying search lines | UCI `position` rejected the engine’s own castling and coronation tokens. In Royal 960, `valid_moves` and `perft` could also list `d1c1` twice for a king step and a castle. Rust accepts search actions and uses the rook square to distinguish the castle. |

The two search depth reductions were observed in C++ traces. The archived engine still passed both game fixtures. The repeating queen move and missed mating net surfaced in Rust after the evaluation changes.

Related adjudication change: `ebc18a2` extends the original bare-kings rule to draw a lone bishop or knight against a bare king by insufficient material, instead of playing on to the 50-move limit.
