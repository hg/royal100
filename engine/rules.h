#pragma once

#include "position.h"
#include <string_view>
#include <variant>
#include <vector>

namespace Rules {
constexpr int DrawHalfMoves = 100;

enum class Choice { Accept, Decline };
using Action = std::variant<Move, Choice>;
enum class Result { Live, Mate, Stalemate, Fifty, InsufficientMaterial };

struct Inspection {
    std::vector<Action> legal;
    Result result = Result::Live;
};

struct Undo {
    StateInfo* pending = nullptr;
    Square crowned = SQ_NONE;
};

bool valid_fen(std::string_view);
Result adjudicate(const Position&, bool hasMoves, bool allowPastInsufficientMaterial = false);
Inspection inspect(const Position&, bool allowPastInsufficientMaterial = false);
Undo choose(Position&, Choice, StateInfo&);
bool apply(Position&, const Action&, StateInfo&, Undo&, bool allowPastInsufficientMaterial = false);
void undo(Position&, const Action&, Undo);
std::string notation(const Action&);
}
