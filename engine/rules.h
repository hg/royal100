#pragma once

#include "position.h"
#include <variant>
#include <vector>

namespace Rules {
enum class Choice { Accept, Decline };
using Action = std::variant<Move, Choice>;
enum class Result { Live, Mate, Stalemate, Fifty };

struct Inspection {
    std::vector<Action> legal;
    Result result = Result::Live;
};

struct Undo {
    StateInfo* pending = nullptr;
    Square crowned = SQ_NONE;
};

bool valid_fen(const std::string&);
Result adjudicate(const Position&, bool hasMoves);
Inspection inspect(const Position&);
Undo choose(Position&, Choice, StateInfo&);
bool apply(Position&, const Action&, StateInfo&, Undo&);
void undo(Position&, const Action&, Undo);
std::string notation(const Action&);
}
