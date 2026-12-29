#include "../search.h"

int main() {
    Search::Line a, b;
    for (int i = 0; i < MAX_PLY; ++i) {
        Search::prepend(b, Rules::Choice::Decline, &a);
        Search::prepend(a, make_move(SQ_A1, SQ_A2), &b);
    }
    Search::prepend(b, Rules::Choice::Accept, &a);
    assert(b.size() == Search::MaxActions);
    assert(std::get<Rules::Choice>(b.front()) == Rules::Choice::Accept);
    assert(std::get<Rules::Choice>(b.back()) == Rules::Choice::Decline);
    Search::prepend(a, Rules::Choice::Accept, &b);
    assert(a.size() == 1);
}
