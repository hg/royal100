#ifndef MOVEGEN_H_INCLUDED
#define MOVEGEN_H_INCLUDED

#include <algorithm>
#include <array>

#include "types.h"

class Position;
bool hasLegalMove(const Position&);

enum GenType {
  CAPTURES,
  QUIETS,
  QUIET_CHECKS,
  EVASIONS,
  NON_EVASIONS,
  LEGAL
};

struct ExtMove {
  Move move;
  int value;

  operator Move() const { return move; }
  void operator=(Move m) { move = m; }

  // Inhibit unwanted implicit conversions to Move
  // with an ambiguity that yields to a compile error.
  operator float() const = delete;
};

inline bool operator<(const ExtMove& f, const ExtMove& s) {
  return f.value < s.value;
}

template<GenType>
ExtMove* generate(const Position& pos, ExtMove* moveList);

/// The MoveList struct is a simple wrapper around generate(). It sometimes comes
/// in handy to use this class instead of the low level generate() function.
template<GenType T>
struct MoveList {

  explicit MoveList(const Position& pos)
      : count(generate<T>(pos, moves.data()) - moves.data()) {}
  const ExtMove* begin() const { return moves.data(); }
  const ExtMove* end() const { return moves.data() + count; }
  size_t size() const { return count; }
  bool contains(Move move) const {
    return std::find(begin(), end(), move) != end();
  }

private:
  std::array<ExtMove, MAX_MOVES> moves;
  size_t count;
};

#endif // #ifndef MOVEGEN_H_INCLUDED
