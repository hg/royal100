#include <algorithm>
#include <bitset>
#include <iostream>

#include "bitboard.h"
#include "misc.h"

uint8_t SquareDistance[SQUARE_NB][SQUARE_NB];

Bitboard LineBB[SQUARE_NB][SQUARE_NB];
Bitboard PseudoAttacks[PIECE_TYPE_NB][SQUARE_NB];
Bitboard SliderRays[SLIDER_RAY_NB][SQUARE_NB];
RoyalStep RoyalSteps[SQUARE_NB][SLIDER_RAY_NB];


/// Bitboards::pretty() returns an ASCII representation of a bitboard suitable
/// to be printed to standard output. Useful for debugging.

const std::string Bitboards::pretty(Bitboard b) {

  std::string s = "+---+---+---+---+---+---+---+---+---+---+\n";

  for (Rank r = RANK_10; r >= RANK_1; --r)
  {
      for (File f = FILE_A; f <= FILE_J; ++f)
          s += b & make_square(f, r) ? "| X " : "|   ";

      s += "| " + std::to_string(1 + r) + "\n+---+---+---+---+---+---+---+---+---+---+\n";
  }
  s += "  a   b   c   d   e   f   g   h   i   j\n";

  return s;
}


/// Bitboards::init() initializes various bitboard tables. It is called at
/// startup and relies on global objects to be already zero-initialized.

void Bitboards::init() {

  for (Square s1 = SQ_A1; s1 <= SQ_J10; ++s1)
      for (Square s2 = SQ_A1; s2 <= SQ_J10; ++s2)
          SquareDistance[s1][s2] = std::max(distance<File>(s1, s2), distance<Rank>(s1, s2));

  constexpr Direction steps[SLIDER_RAY_NB] = {
      NORTH, NORTH_EAST, EAST, NORTH_WEST, SOUTH, SOUTH_EAST, WEST, SOUTH_WEST
  };
  for (int ray = 0; ray < SLIDER_RAY_NB; ++ray)
      for (Square s = SQ_A1; s <= SQ_J10; ++s)
          for (Square to = s; safe_destination(to, steps[ray]); )
              SliderRays[ray][s] |= (to += steps[ray]);

  for (Square s1 = SQ_A1; s1 <= SQ_J10; ++s1)
  {
      for (int step : {NORTH, NORTH_EAST, EAST, SOUTH_EAST, SOUTH, SOUTH_WEST, WEST, NORTH_WEST} )
         PseudoAttacks[KING][s1] |= safe_destination(s1, step);

      for (int step : {NORTH+NORTH+EAST, EAST+EAST+NORTH,
                       EAST+EAST+SOUTH, SOUTH+SOUTH+EAST,
                       SOUTH+SOUTH+WEST, WEST+WEST+SOUTH,
                       WEST+WEST+NORTH, NORTH+NORTH+WEST} )
         PseudoAttacks[KNIGHT][s1] |= safe_destination(s1, step);

      PseudoAttacks[QUEEN][s1]  = PseudoAttacks[BISHOP][s1] = attacks_bb<BISHOP>(s1, 0);
      PseudoAttacks[QUEEN][s1] |= PseudoAttacks[  ROOK][s1] = attacks_bb<  ROOK>(s1, 0);

      Bitboard royalAttacks = PseudoAttacks[KING][s1];
      for (int ray = 0; ray < SLIDER_RAY_NB; ++ray)
      {
          const Direction step = steps[ray];
          const Bitboard target = safe_destination(s1, 2 * step);
          if (!target)
              continue;

          const Square to = s1 + step + step;
          const Bitboard through = (PseudoAttacks[ROOK][s1] & to)
                                 ? royal_wall(s1, to)
                                 : safe_destination(s1, step);
          RoyalSteps[s1][ray] = {through, target};
          royalAttacks |= target;
      }
      PseudoAttacks[PRINCESS][s1] = PseudoAttacks[PRINCE][s1] = royalAttacks;

      for (PieceType pt : { BISHOP, ROOK })
          for (Square s2 = SQ_A1; s2 <= SQ_J10; ++s2)
              if (PseudoAttacks[pt][s1] & s2)
              {
                  LineBB[s1][s2] = (attacks_bb(pt, s1, 0) & attacks_bb(pt, s2, 0)) | s1 | s2;
              }
  }
}

