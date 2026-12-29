#include <algorithm>
#include <bit>
#include <bitset>
#include <iostream>

#include "bitboard.h"
#include "misc.h"

namespace {

struct Tables {
  SquareDistanceTable squareDistance{};
  LineBBTable lineBB{};
  PseudoAttacksTable pseudoAttacks{};
  SliderRaysTable sliderRays{};
  RoyalStepsTable royalSteps{};
};

constexpr Bitboard bishop_attacks(const Tables& t, Square s) {
  return t.sliderRays[RAY_NORTH_EAST][s] | t.sliderRays[RAY_NORTH_WEST][s]
       | t.sliderRays[RAY_SOUTH_EAST][s] | t.sliderRays[RAY_SOUTH_WEST][s];
}

constexpr Bitboard rook_attacks(const Tables& t, Square s) {
  return t.sliderRays[RAY_NORTH][s] | t.sliderRays[RAY_EAST][s]
       | t.sliderRays[RAY_SOUTH][s] | t.sliderRays[RAY_WEST][s];
}

constexpr Bitboard slider_attacks(const Tables& t, PieceType pt, Square s) {
  return pt == BISHOP ? bishop_attacks(t, s)
       : pt == ROOK   ? rook_attacks(t, s)
                      : bishop_attacks(t, s) | rook_attacks(t, s);
}

consteval Tables build_tables() {
  Tables t{};

  for (Square s1 = SQ_A1; s1 <= SQ_J10; ++s1)
      for (Square s2 = SQ_A1; s2 <= SQ_J10; ++s2)
          t.squareDistance[s1][s2] = std::max(distance<File>(s1, s2), distance<Rank>(s1, s2));

  constexpr Direction steps[SLIDER_RAY_NB] = {
      NORTH, NORTH_EAST, EAST, NORTH_WEST, SOUTH, SOUTH_EAST, WEST, SOUTH_WEST
  };
  for (int ray = 0; ray < SLIDER_RAY_NB; ++ray)
      for (Square s = SQ_A1; s <= SQ_J10; ++s)
          for (Square to = s; safe_destination(to, steps[ray]); )
              t.sliderRays[ray][s] |= (to += steps[ray]);

  for (Square s1 = SQ_A1; s1 <= SQ_J10; ++s1)
  {
      for (int step : {NORTH, NORTH_EAST, EAST, SOUTH_EAST, SOUTH, SOUTH_WEST, WEST, NORTH_WEST} )
         t.pseudoAttacks[KING][s1] |= safe_destination(s1, step);

      for (int step : {NORTH+NORTH+EAST, EAST+EAST+NORTH,
                       EAST+EAST+SOUTH, SOUTH+SOUTH+EAST,
                       SOUTH+SOUTH+WEST, WEST+WEST+SOUTH,
                       WEST+WEST+NORTH, NORTH+NORTH+WEST} )
         t.pseudoAttacks[KNIGHT][s1] |= safe_destination(s1, step);

      t.pseudoAttacks[QUEEN][s1] = t.pseudoAttacks[BISHOP][s1] = bishop_attacks(t, s1);
      t.pseudoAttacks[QUEEN][s1] |= t.pseudoAttacks[ROOK][s1] = rook_attacks(t, s1);

      Bitboard royalAttacks = t.pseudoAttacks[KING][s1];
      for (int ray = 0; ray < SLIDER_RAY_NB; ++ray)
      {
          const Direction step = steps[ray];
          const Bitboard target = safe_destination(s1, 2 * step);
          if (!target)
              continue;

          const Square to = s1 + step + step;
          const Bitboard through = (t.pseudoAttacks[ROOK][s1] & to)
                                 ? royal_wall(s1, to)
                                 : safe_destination(s1, step);
          t.royalSteps[s1][ray] = {through, target};
          royalAttacks |= target;
      }
      t.pseudoAttacks[PRINCESS][s1] = t.pseudoAttacks[PRINCE][s1] = royalAttacks;

      for (PieceType pt : { BISHOP, ROOK })
          for (Square s2 = SQ_A1; s2 <= SQ_J10; ++s2)
              if (t.pseudoAttacks[pt][s1] & s2)
              {
                  t.lineBB[s1][s2] = (slider_attacks(t, pt, s1) & slider_attacks(t, pt, s2)) | s1 | s2;
              }
  }

  return t;
}

constexpr Tables tables = build_tables();

} // namespace

constexpr SquareDistanceTable SquareDistance = tables.squareDistance;
constexpr LineBBTable LineBB = tables.lineBB;
constexpr PseudoAttacksTable PseudoAttacks = tables.pseudoAttacks;
constexpr SliderRaysTable SliderRays = tables.sliderRays;
constexpr RoyalStepsTable RoyalSteps = tables.royalSteps;

namespace {

consteval bool square_distance_is_valid() {
  const Tables& t = tables;

  for (Square s1 = SQ_A1; s1 <= SQ_J10; ++s1)
      for (Square s2 = SQ_A1; s2 <= SQ_J10; ++s2)
      {
          if (t.squareDistance[s1][s2] != std::max(distance<File>(s1, s2), distance<Rank>(s1, s2)))
              return false;
          if (t.squareDistance[s1][s2] != t.squareDistance[s2][s1])
              return false;
      }

  return true;
}

consteval bool line_bb_is_valid() {
  const Tables& t = tables;

  for (Square s1 = SQ_A1; s1 <= SQ_J10; ++s1)
      for (Square s2 = SQ_A1; s2 <= SQ_J10; ++s2)
      {
          if (t.lineBB[s1][s2] != t.lineBB[s2][s1])
              return false;

          const bool alignedSquares = (t.pseudoAttacks[BISHOP][s1] & s2)
                                   || (t.pseudoAttacks[ROOK][s1] & s2);
          if (bool(t.lineBB[s1][s2]) != alignedSquares)
              return false;
          if (alignedSquares && (!(t.lineBB[s1][s2] & s1) || !(t.lineBB[s1][s2] & s2)))
              return false;
      }

  return true;
}

consteval bool pseudo_attacks_are_symmetric() {
  const Tables& t = tables;

  for (PieceType pt : {KING, KNIGHT, BISHOP, ROOK, PRINCESS, QUEEN, PRINCE})
      for (Square s1 = SQ_A1; s1 <= SQ_J10; ++s1)
      {
          if (t.pseudoAttacks[pt][s1] & s1)
              return false;

          for (Bitboard b = t.pseudoAttacks[pt][s1]; b; )
          {
              const Square s2 = pop_lsb(&b);
              if (!(t.pseudoAttacks[pt][s2] & s1))
                  return false;
          }
      }

  return true;
}

consteval bool lies_on_ray(int ray, Square s, Square to) {
  const int df = int(file_of(to)) - int(file_of(s));
  const int dr = int(rank_of(to)) - int(rank_of(s));

  switch (SliderRay(ray)) {
    case RAY_NORTH:      return df == 0 && dr > 0;
    case RAY_NORTH_EAST: return df == dr && df > 0;
    case RAY_EAST:       return dr == 0 && df > 0;
    case RAY_NORTH_WEST: return df == -dr && df < 0;
    case RAY_SOUTH:      return df == 0 && dr < 0;
    case RAY_SOUTH_EAST: return df == -dr && df > 0;
    case RAY_WEST:       return dr == 0 && df < 0;
    case RAY_SOUTH_WEST: return df == dr && df < 0;
    default:             return false;
  }
}

consteval bool slider_rays_partition_queen_attacks() {
  const Tables& t = tables;

  for (Square s = SQ_A1; s <= SQ_J10; ++s)
  {
      Bitboard rays = 0;
      for (int ray = 0; ray < SLIDER_RAY_NB; ++ray)
      {
          const Bitboard rayBB = t.sliderRays[ray][s];
          if (rayBB & s)
              return false;
          if (rays & rayBB)
              return false;
          for (Bitboard b = rayBB; b; )
          {
              const Square to = pop_lsb(&b);
              if (!lies_on_ray(ray, s, to))
                  return false;
          }
          rays |= rayBB;
      }

      if (rays != t.pseudoAttacks[QUEEN][s])
          return false;
      if ((t.pseudoAttacks[BISHOP][s] | t.pseudoAttacks[ROOK][s]) != t.pseudoAttacks[QUEEN][s])
          return false;
      if (slider_attacks(t, BISHOP, s) != t.pseudoAttacks[BISHOP][s])
          return false;
      if (slider_attacks(t, ROOK, s) != t.pseudoAttacks[ROOK][s])
          return false;
      if (slider_attacks(t, QUEEN, s) != t.pseudoAttacks[QUEEN][s])
          return false;
  }

  return true;
}

consteval bool royal_steps_are_valid() {
  const Tables& t = tables;

  for (Square s = SQ_A1; s <= SQ_J10; ++s)
  {
      Bitboard royal = t.pseudoAttacks[KING][s];
      for (int ray = 0; ray < SLIDER_RAY_NB; ++ray)
      {
          const auto& step = t.royalSteps[s][ray];
          if (bool(step.through) != bool(step.target))
              return false;
          if (more_than_one(step.target))
              return false;
          if (step.target && !(step.target & t.pseudoAttacks[PRINCE][s]))
              return false;
          if (step.target)
          {
              const Square to = lsb(step.target);
              if (!lies_on_ray(ray, s, to) || t.squareDistance[s][to] != 2)
                  return false;

              const Bitboard expectedThrough = (t.pseudoAttacks[ROOK][s] & to)
                                             ? royal_wall(s, to)
                                             : between_bb(s, to);
              if (step.through != expectedThrough)
                  return false;
          }
          royal |= step.target;
      }
      if (royal != t.pseudoAttacks[PRINCE][s])
          return false;
  }

  return true;
}

static_assert(square_distance_is_valid(), "square distance table is inconsistent");
static_assert(line_bb_is_valid(), "line bitboards are inconsistent");
static_assert(pseudo_attacks_are_symmetric(), "pseudo attacks are not symmetric");
static_assert(slider_rays_partition_queen_attacks(), "slider rays do not partition queen attacks");
static_assert(royal_steps_are_valid(), "royal steps are inconsistent");

} // namespace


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
