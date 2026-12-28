#pragma once

#include <bitset>
#include <functional>

#include "types.h"

class Position;

namespace Endgame {
using TradeTables = std::bitset<PIECE_TYPE_NB>;

bool covers(const Position&);
// Table construction can resume on the next search if interrupted.
bool prepare(const Position&, const std::function<bool()>& interrupted);
// Select the ready mating tables that this root can reach by trading.
TradeTables prepare_trades(const Position&, const std::function<bool()>& interrupted);
Value probe_trade(const Position&, int ply, const TradeTables&);
// Score from the side to move after a move in a prepared ending: mate, draw,
// or a known win ranked by progress toward a capture or pawn push.
Value score(const Position&, int ply);
}
