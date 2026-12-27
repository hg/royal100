#include "bareking.h"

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
int index(Square king, Square piece, Square defender, bool attacking) {
    auto reflect = [king](Square s) {
        File file = file_of(s);
        Rank rank = rank_of(s);
        return make_square(file_of(king) >= HalfFiles ? File(FILE_J - file) : file,
                           rank_of(king) >= HalfRanks ? Rank(RANK_10 - rank) : rank);
    };
    Square reflected = reflect(king);
    int kingIndex = rank_of(reflected) * HalfFiles + file_of(reflected);
    return ((kingIndex * SQUARE_NB + reflect(piece)) * SQUARE_NB + reflect(defender)) * 2 + attacking;
}

template<PieceType Pt>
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
                for (Square piece = SQ_A1; piece < SQ_NONE; ++piece)
                {
                    if (piece == king) continue;
                    Bitboard attacked = kingZone | attacks_bb<Pt>(piece, square_bb(king));
                    for (Bitboard squares = AllSquares & ~(kingZone | piece); squares;)
                    {
                        Square defender = pop_lsb(&squares);
                        int key = index(king, piece, defender, false);
                        // An unprotected piece can be captured for a K+K draw.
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
            Square piece = Square(key % SQUARE_NB);
            key /= SQUARE_NB;
            Square king = make_square(File(key % HalfFiles), Rank(key / HalfFiles));

            if (attacking)
            {
                Bitboard from = attacks_bb<KING>(defender) & ~(attacks_bb<KING>(king) | king | piece);
                while (from)
                {
                    int parent = index(king, piece, pop_lsb(&from), false);
                    if (plies[parent] == Unknown && --escapes[parent] == 0)
                        add(parent);
                }
            }
            else
            {
                // On the attacker's turn the defender cannot already be in check.
                Bitboard pieceFrom = attacks_bb<Pt>(piece, king | defender)
                                   & ~(king | defender | attacks_bb<Pt>(defender, square_bb(king)));
                while (pieceFrom)
                {
                    int parent = index(king, pop_lsb(&pieceFrom), defender, true);
                    if (plies[parent] == Unknown) add(parent);
                }
                Bitboard kingFrom = attacks_bb<KING>(king) & ~(attacks_bb<KING>(defender) | defender | piece);
                while (kingFrom)
                {
                    Square from = pop_lsb(&kingFrom);
                    // Test the check with the king on its old square. One king
                    // can block a diagonal royal attack, but not a straight one.
                    if (attacks_bb<Pt>(piece, square_bb(from)) & defender) continue;
                    int parent = index(from, piece, defender, true);
                    if (plies[parent] == Unknown) add(parent);
                }
            }
        }
    }
};

} // namespace

bool BareKing::covers(const Position& pos) {
    // With a bare defender and nonadjacent kings, the attacking king is
    // never in check. A prince's succession rules cannot change the game.
    return !pos.pending() && pos.count<ALL_PIECES>() == 3
        && (pos.pieces(QUEEN) | pos.pieces(PRINCE, PRINCESS))
        && distance(pos.square<KING>(WHITE), pos.square<KING>(BLACK)) > 1;
}

Value BareKing::score(const Position& pos, int ply) {
    Bitboard pieces = pos.pieces(QUEEN) | pos.pieces(PRINCE, PRINCESS);
    if (!pieces) return VALUE_DRAW;

    Square piece = lsb(pieces);
    Color strong = color_of(pos.piece_on(piece));
    bool attacking = pos.side_to_move() == strong;
    int key = index(pos.square<KING>(strong), piece, pos.square<KING>(~strong), attacking);
    int plies;
    if (type_of(pos.piece_on(piece)) == QUEEN)
    {
        static const MateDistances<QUEEN> queen;
        plies = queen.plies[key];
    }
    else
    {
        static const MateDistances<PRINCE> royal;
        plies = royal.plies[key];
    }
    if (plies > Rules::DrawHalfMoves - pos.rule50_count()) return VALUE_DRAW;
    return attacking ? mate_in(ply + plies) : mated_in(ply + plies);
}
