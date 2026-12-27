#include "queenmate.h"

#include <array>
#include <vector>

#include "bitboard.h"
#include "rules.h"

namespace {

constexpr int HalfFiles = FILE_NB / 2;
constexpr int HalfRanks = RANK_NB / 2;
constexpr int PositionCount = HalfFiles * HalfRanks * SQUARE_NB * SQUARE_NB * 2;
constexpr uint8_t Unknown = 255;

// Reflect the strong king into the bottom left quadrant. On an even board
// each square has a unique reflection, so a defending move keeps its index orientation.
int index(Square king, Square queen, Square defender, bool attacking) {
    auto reflect = [king](Square s) {
        File file = file_of(s);
        Rank rank = rank_of(s);
        return make_square(file_of(king) >= HalfFiles ? File(FILE_J - file) : file,
                           rank_of(king) >= HalfRanks ? Rank(RANK_10 - rank) : rank);
    };
    Square reflected = reflect(king);
    int kingIndex = rank_of(reflected) * HalfFiles + file_of(reflected);
    return ((kingIndex * SQUARE_NB + reflect(queen)) * SQUARE_NB + reflect(defender)) * 2 + attacking;
}

struct MateDistances {
    std::array<uint8_t, PositionCount> plies;

    MateDistances() {
        plies.fill(Unknown);
        std::vector<uint8_t> escapes(PositionCount);
        std::vector<int> queue;

        for (Rank rank = RANK_1; rank < HalfRanks; ++rank)
            for (File file = FILE_A; file < HalfFiles; ++file)
            {
                Square king = make_square(file, rank);
                Bitboard kingZone = attacks_bb<KING>(king) | king;
                for (Square queen = SQ_A1; queen < SQ_NONE; ++queen)
                {
                    if (queen == king) continue;
                    Bitboard attacked = kingZone | attacks_bb<QUEEN>(queen, square_bb(king));
                    for (Bitboard squares = AllSquares & ~(kingZone | queen); squares;)
                    {
                        Square defender = pop_lsb(&squares);
                        int key = index(king, queen, defender, false);
                        // The queen's own square is not in her attack mask. An
                        // unprotected queen capture is an escape to a K+K draw.
                        escapes[key] = popcount(attacks_bb<KING>(defender) & ~attacked);
                        if (!escapes[key] && (attacked & defender))
                        {
                            plies[key] = 0;
                            queue.push_back(key);
                        }
                    }
                }
            }

        // Work backwards from mates in order of increasing distance. The attacker
        // needs one winning move; the defender must have run out of safe replies.
        for (size_t i = 0; i < queue.size(); ++i)
        {
            int key = queue[i];
            int next = plies[key] + 1;
            if (next > Rules::DrawHalfMoves) break;
            auto add = [&](int parent) {
                plies[parent] = next;
                queue.push_back(parent);
            };
            bool attacking = key % 2;
            key /= 2;
            Square defender = Square(key % SQUARE_NB);
            key /= SQUARE_NB;
            Square queen = Square(key % SQUARE_NB);
            key /= SQUARE_NB;
            Square king = make_square(File(key % HalfFiles), Rank(key / HalfFiles));

            if (attacking)
            {
                Bitboard from = attacks_bb<KING>(defender) & ~(attacks_bb<KING>(king) | king | queen);
                while (from)
                {
                    int parent = index(king, queen, pop_lsb(&from), false);
                    if (plies[parent] == Unknown && --escapes[parent] == 0)
                        add(parent);
                }
            }
            else
            {
                // On the attacker's turn the defender cannot already be in check.
                Bitboard queenFrom = attacks_bb<QUEEN>(queen, king | defender)
                                   & ~(king | defender | attacks_bb<QUEEN>(defender, square_bb(king)));
                while (queenFrom)
                {
                    int parent = index(king, pop_lsb(&queenFrom), defender, true);
                    if (plies[parent] == Unknown) add(parent);
                }
                Bitboard kingFrom = attacks_bb<KING>(king) & ~(attacks_bb<KING>(defender) | defender | queen);
                if (attacks_bb<QUEEN>(queen) & defender)
                    kingFrom &= between_bb(queen, defender);
                while (kingFrom)
                {
                    int parent = index(pop_lsb(&kingFrom), queen, defender, true);
                    if (plies[parent] == Unknown) add(parent);
                }
            }
        }
    }
};

} // namespace

bool QueenMate::covers(const Position& pos) {
    return pos.count<QUEEN>() == 1 && pos.pieces() == pos.pieces(KING, QUEEN);
}

Value QueenMate::score(const Position& pos, int ply) {
    if (!pos.pieces(QUEEN)) return VALUE_DRAW;

    static const MateDistances table;
    Square queen = lsb(pos.pieces(QUEEN));
    Color strong = color_of(pos.piece_on(queen));
    bool attacking = pos.side_to_move() == strong;
    int plies = table.plies[index(pos.square<KING>(strong), queen, pos.square<KING>(~strong), attacking)];
    if (plies > Rules::DrawHalfMoves - pos.rule50_count()) return VALUE_DRAW;
    return attacking ? mate_in(ply + plies) : mated_in(ply + plies);
}
