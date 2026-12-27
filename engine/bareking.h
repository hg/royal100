#pragma once

#include "types.h"

class Position;

namespace BareKing {
bool covers(const Position&);
// Exact score from the side to move, after a move in a covered ending.
Value score(const Position&, int ply);
}
