#pragma once
#include "position.h"

namespace Rules {
std::string request(const std::string&, Position* root = nullptr, StateListPtr* history = nullptr);
void worker();
}
