#include "endgame.h"

#include <algorithm>
#include <array>
#include <cassert>
#include <type_traits>
#include <unordered_map>
#include <vector>

#include "bitboard.h"
#include "rules.h"

namespace {

Bitboard mating_pieces(const Position& pos) {
    return pos.pieces(ROOK, QUEEN) | pos.pieces(PRINCE, PRINCESS);
}

constexpr int HalfFiles = FILE_NB / 2;
constexpr int HalfRanks = RANK_NB / 2;
constexpr int PositionCount = HalfFiles * HalfRanks * SQUARE_NB * SQUARE_NB * 2;
constexpr uint8_t Unknown = 255;

// Reflect the strong king into the bottom left quadrant. On an even board
// each square has a unique reflection, so a defending move keeps its index orientation.
int mate_index(Square king, Square piece, Square defender, bool attacking) {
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
    std::vector<uint8_t> escapes;
    std::vector<int> queue;
    int initialized = 0;
    size_t cursor = 0;
    bool ready = false;

    void seed(Square king) {
        Bitboard kingZone = attacks_bb<KING>(king) | king;
        for (Bitboard pieces = AllSquares & ~square_bb(king); pieces;)
        {
            Square piece = pop_lsb(&pieces);
            Bitboard attacked = kingZone | attacks_bb<Pt>(piece, square_bb(king));
            for (Bitboard squares = AllSquares & ~(kingZone | piece); squares;)
            {
                Square defender = pop_lsb(&squares);
                int key = mate_index(king, piece, defender, false);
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

    void expand(int key) {
        int next = plies[key] + 1;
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
                int parent = mate_index(king, piece, pop_lsb(&from), false);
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
                int parent = mate_index(king, pop_lsb(&pieceFrom), defender, true);
                if (plies[parent] == Unknown) add(parent);
            }
            Bitboard kingFrom = attacks_bb<KING>(king) & ~(attacks_bb<KING>(defender) | defender | piece);
            while (kingFrom)
            {
                Square from = pop_lsb(&kingFrom);
                // The king on its old square might block a diagonal royal attack.
                if (attacks_bb<Pt>(piece, square_bb(from)) & defender) continue;
                int parent = mate_index(from, piece, defender, true);
                if (plies[parent] == Unknown) add(parent);
            }
        }
    }

    bool prepare(const std::function<bool()>& interrupted) {
        if (ready) return true;
        if (!initialized)
        {
            if (interrupted()) return false;
            plies.fill(Unknown);
            escapes.resize(PositionCount);
        }
        while (initialized < HalfRanks * HalfFiles)
        {
            if (interrupted()) return false;
            seed(make_square(File(initialized % HalfFiles), Rank(initialized / HalfFiles)));
            ++initialized;
        }
        // The attacker needs one winning move; the defender must run out of escapes.
        while (cursor < queue.size() && plies[queue[cursor]] < Rules::DrawHalfMoves)
        {
            if (interrupted()) return false;
            size_t end = std::min(cursor + 2048, queue.size());
            while (cursor < end && plies[queue[cursor]] < Rules::DrawHalfMoves)
                expand(queue[cursor++]);
        }
        std::vector<uint8_t>().swap(escapes);
        std::vector<int>().swap(queue);
        ready = true;
        return true;
    }
};

template<PieceType Pt>
MateDistances<Pt>& mating_piece_table() {
    static MateDistances<Pt> table{};
    return table;
}

const std::array<uint8_t, PositionCount>& mating_piece_plies(PieceType type) {
    switch (type)
    {
    case QUEEN: return mating_piece_table<QUEEN>().plies;
    case ROOK: return mating_piece_table<ROOK>().plies;
    default: return mating_piece_table<PRINCE>().plies;
    }
}

// Solve one pawn square at a time, from promotion back down the board.
// Each entry measures the distance to mate or to a winning pawn push,
// which resets the halfmove clock. The pawn is normalized to the white side.
struct PawnDistances {
    static constexpr int PlaneSize = SQUARE_NB * SQUARE_NB * 2;
    static constexpr int Count = (RANK_10 - RANK_2) * HalfFiles;
    std::array<std::array<uint8_t, PlaneSize>, Count> plies;
    int remaining = Count;

    static int slot(Square pawn) {
        return (rank_of(pawn) - RANK_2) * HalfFiles + file_of(pawn);
    }

    static int index(Square king, Square defender, bool attacking) {
        return (king * SQUARE_NB + defender) * 2 + attacking;
    }

    int probe(Square king, Square pawn, Square defender, bool attacking) const {
        if (file_of(pawn) >= HalfFiles)
        {
            king = flip_file(king);
            pawn = flip_file(pawn);
            defender = flip_file(defender);
        }
        return plies[slot(pawn)][index(king, defender, attacking)];
    }

    bool winning_push(Square king, Square pawn, Square defender) const {
        Rank rank = rank_of(pawn);
        if (rank == RANK_9)
        {
            Square to = pawn + NORTH;
            if (to == king || to == defender) return false;
            int key = mate_index(king, to, defender, false);
            return mating_piece_table<QUEEN>().plies[key] != Unknown
                || mating_piece_table<ROOK>().plies[key] != Unknown;
        }
        // Rank two allows a triple push and rank three allows a double push.
        int pushes = rank == RANK_2 ? 3 : rank == RANK_3 ? 2 : 1;
        for (Square to = pawn + NORTH; pushes > 0; --pushes, to += NORTH)
        {
            if (to == king || to == defender) break;
            if (probe(king, to, defender, false) != Unknown) return true;
        }
        return false;
    }

    void solve(Square pawn) {
        auto& plane = plies[slot(pawn)];
        plane.fill(Unknown);
        std::array<uint8_t, PlaneSize / 2> escapes{};
        std::vector<int> queue, pushes;
        Bitboard pawnAttacks = pawn_attacks_bb(WHITE, pawn);

        for (Bitboard kings = AllSquares & ~square_bb(pawn); kings;)
        {
            Square king = pop_lsb(&kings);
            Bitboard kingZone = attacks_bb<KING>(king) | king;
            Bitboard attacked = kingZone | pawnAttacks;
            for (Bitboard squares = AllSquares & ~(kingZone | pawn); squares;)
            {
                Square defender = pop_lsb(&squares);
                int key = index(king, defender, false);
                // A free capture of the pawn stays in this count as a draw.
                escapes[key / 2] = popcount(attacks_bb<KING>(defender) & ~attacked);
                if (pawnAttacks & defender)
                {
                    if (!escapes[key / 2])
                    {
                        plane[key] = 0;
                        queue.push_back(key);
                    }
                }
                else if (winning_push(king, pawn, defender))
                {
                    plane[key + 1] = 1;
                    pushes.push_back(key + 1);
                }
            }
        }
        queue.insert(queue.end(), pushes.begin(), pushes.end());

        for (size_t i = 0; i < queue.size(); ++i)
        {
            int key = queue[i];
            int next = plane[key] + 1;
            if (next > Rules::DrawHalfMoves) break;
            auto add = [&](int parent) {
                plane[parent] = next;
                queue.push_back(parent);
            };
            bool attacking = key % 2;
            Square defender = Square(key / 2 % SQUARE_NB);
            Square king = Square(key / 2 / SQUARE_NB);
            if (attacking)
            {
                Bitboard from = attacks_bb<KING>(defender) & ~(attacks_bb<KING>(king) | king | pawn);
                while (from)
                {
                    int parent = index(king, pop_lsb(&from), false);
                    if (plane[parent] == Unknown && --escapes[parent / 2] == 0)
                        add(parent);
                }
            }
            else if (!(pawnAttacks & defender))
            {
                Bitboard from = attacks_bb<KING>(king) & ~(attacks_bb<KING>(defender) | defender | pawn);
                while (from)
                {
                    int parent = index(pop_lsb(&from), defender, true);
                    if (plane[parent] == Unknown) add(parent);
                }
            }
        }
    }

    bool prepare(const std::function<bool()>& interrupted) {
        if (!mating_piece_table<QUEEN>().prepare(interrupted)
            || !mating_piece_table<ROOK>().prepare(interrupted))
            return false;
        while (remaining)
        {
            if (interrupted()) return false;
            --remaining;
            solve(make_square(File(remaining % HalfFiles), Rank(RANK_2 + remaining / HalfFiles)));
        }
        return true;
    }
};

PawnDistances& pawn_distances() {
    static PawnDistances table{};
    return table;
}

// Normalize the first minor into the triangle a1-e1-e5. Positions on its
// diagonal can still have two orientations; the table keeps both.
struct MinorSymmetry {
    static constexpr int Count = HalfFiles * (HalfFiles + 1) / 2;
    std::array<std::array<Square, SQUARE_NB>, 8> squares{};
    std::array<Square, Count> anchors{};
    std::array<int, SQUARE_NB> orientation{};
    std::array<int, SQUARE_NB> slot{};

    constexpr MinorSymmetry() {
        for (Square s = SQ_A1; s < SQ_NONE; ++s)
        {
            int view = (file_of(s) >= HalfFiles) + 2 * (rank_of(s) >= HalfRanks);
            for (int i = 0; i < 4; ++i)
            {
                Square reflected = i & 1 ? flip_file(s) : s;
                if (i & 2) reflected = flip_rank(reflected);
                squares[i][s] = reflected;
                squares[i + 4][s] = make_square(File(rank_of(reflected)), Rank(file_of(reflected)));
            }
            Square anchor = squares[view][s];
            if (int(rank_of(anchor)) > int(file_of(anchor)))
            {
                view += 4;
                anchor = squares[view][s];
            }
            orientation[s] = view;
            int file = file_of(anchor);
            slot[s] = file * (file + 1) / 2 + rank_of(anchor);
            anchors[slot[s]] = anchor;
        }
    }
};

constexpr MinorSymmetry MinorViews;

template<PieceType First, PieceType Second = KNIGHT>
struct MinorMateDistances {
    // Opposite-coloured bishops only use half the squares for the second bishop.
    static constexpr int SecondSquares = Second == BISHOP ? SQUARE_NB / 2 : SQUARE_NB;
    static constexpr int Count = MinorViews.Count * SQUARE_NB * SecondSquares * SQUARE_NB * 2;
    // Unresolved defending positions store the number of safe replies in
    // the same byte as the eventual distance plus one. Zero is unvisited.
    // An unprotected minor can be captured for a draw.
    static constexpr int EscapeBase = 128;
    static_assert(Rules::DrawHalfMoves + 1 < EscapeBase);
    // Most knight pairs cannot force mate. Store only the states reached
    // by working backwards from checkmates in that ending.
    std::conditional_t<First == KNIGHT, std::unordered_map<int, uint8_t>, std::vector<uint8_t>> plies;
    std::vector<int> current, next;
    int initialized = 0;
    int distance = 1;
    size_t cursor = 0;
    bool ready = false;

    static int index(int slot, Square king, Square second, Square defender, bool attacking) {
        int secondIndex = Second == BISHOP ? second / 2 : second;
        return (((slot * SQUARE_NB + king) * SecondSquares + secondIndex) * SQUARE_NB + defender) * 2 + attacking;
    }

    int probe(Square first, Square king, Square second, Square defender, bool attacking) const {
        const auto& view = MinorViews.squares[MinorViews.orientation[first]];
        int key = index(MinorViews.slot[first], view[king], view[second], view[defender], attacking);
        if constexpr (First == KNIGHT)
        {
            auto it = plies.find(key);
            return it == plies.end() ? Unknown : it->second - 1;
        }
        else
            return plies[key] - 1;
    }

    void seed(int slot, Square king) {
        Square first = MinorViews.anchors[slot];
        if (king == first) return;
        Bitboard kingZone = attacks_bb<KING>(king) | king;
        for (Bitboard pieces = AllSquares & ~(first | king); pieces;)
        {
            Square second = pop_lsb(&pieces);
            if (Second == BISHOP && !opposite_colors(first, second)) continue;
            Bitboard attacked = kingZone | attacks_bb<First>(first, king | second)
                                         | attacks_bb<Second>(second, king | first);
            for (Bitboard kings = attacked & ~(kingZone | first | second); kings;)
            {
                Square defender = pop_lsb(&kings);
                if (!(attacks_bb<KING>(defender) & ~attacked))
                {
                    int key = index(slot, king, second, defender, false);
                    plies[key] = 1;
                    current.push_back(key);
                }
            }
        }
    }

    void win(int slot, Square king, Square second, Square defender, bool attacking) {
        int key = index(slot, king, second, defender, attacking);
        if (plies[key] && plies[key] < EscapeBase) return;
        plies[key] = distance + 1;
        next.push_back(key);

        // Queue both orientations on the diagonal so moving this minor can
        // find predecessors on either side of it.
        Square first = MinorViews.anchors[slot];
        if (int(file_of(first)) == int(rank_of(first)))
        {
            const auto& transpose = MinorViews.squares[4];
            int mirror = index(slot, transpose[king], transpose[second], transpose[defender], attacking);
            if (mirror != key)
            {
                assert(!plies[mirror] || plies[mirror] >= EscapeBase);
                plies[mirror] = distance + 1;
                next.push_back(mirror);
            }
        }
    }

    void expand(int key) {
        bool attacking = key % 2;
        key /= 2;
        Square defender = Square(key % SQUARE_NB);
        key /= SQUARE_NB;
        int secondIndex = key % SecondSquares;
        key /= SecondSquares;
        Square king = Square(key % SQUARE_NB);
        int slot = key / SQUARE_NB;
        Square first = MinorViews.anchors[slot];
        Square second = Square(secondIndex);
        if constexpr (Second == BISHOP)
        {
            second = Square(secondIndex * 2);
            if (!opposite_colors(first, second)) ++second;
        }
        Bitboard defenderMoves = attacks_bb<KING>(defender);

        if (attacking)
        {
            Bitboard kingZone = attacks_bb<KING>(king) | king;
            Bitboard attacked = kingZone | attacks_bb<First>(first, king | second)
                                         | attacks_bb<Second>(second, king | first);
            Bitboard from = defenderMoves & ~(kingZone | first | second);
            while (from)
            {
                Square oldDefender = pop_lsb(&from);
                auto& count = plies[index(slot, king, second, oldDefender, false)];
                if (!count)
                    count = EscapeBase + popcount(attacks_bb<KING>(oldDefender) & ~attacked);
                if (count > EscapeBase && --count == EscapeBase)
                    win(slot, king, second, oldDefender, false);
            }
            return;
        }

        // The old attacking position cannot already check the defender.
        // The second bishop cannot check on the first bishop's colour,
        // and vice versa, so neither can move out of the other's line.
        Bitboard otherChecks = attacks_bb<Second>(defender, king | first);
        if (!(otherChecks & second))
        {
            Bitboard firstFrom = attacks_bb<First>(first, king | second | defender)
                                & ~(king | second | defender | attacks_bb<First>(defender, king | second));
            while (firstFrom)
            {
                Square from = pop_lsb(&firstFrom);
                const auto& view = MinorViews.squares[MinorViews.orientation[from]];
                win(MinorViews.slot[from], view[king], view[second], view[defender], true);
            }
        }

        Bitboard kingFrom = attacks_bb<KING>(king) & ~(defenderMoves | defender | first | second);
        while (kingFrom)
        {
            Square from = pop_lsb(&kingFrom);
            if (!(attacks_bb<First>(first, from | second) & defender)
                && !(attacks_bb<Second>(second, from | first) & defender))
                win(slot, from, second, defender, true);
        }

        Bitboard secondFrom = attacks_bb<Second>(second, king | first | defender)
                            & ~(king | first | defender | otherChecks);
        while (secondFrom)
        {
            Square from = pop_lsb(&secondFrom);
            if (!(attacks_bb<First>(first, king | from) & defender))
                win(slot, king, from, defender, true);
        }
    }

    bool prepare(const std::function<bool()>& interrupted) {
        if (ready) return true;
        if constexpr (First != KNIGHT)
        {
            if (plies.empty())
            {
                if (interrupted()) return false;
                plies.resize(Count);
            }
        }
        // Bound the work between time/stop checks and resume short searches
        // where they left off.
        while (initialized < MinorViews.Count * SQUARE_NB)
        {
            if (interrupted()) return false;
            seed(initialized / SQUARE_NB, Square(initialized % SQUARE_NB));
            ++initialized;
        }
        while (!current.empty() && distance <= Rules::DrawHalfMoves)
        {
            if (interrupted()) return false;
            size_t end = std::min(cursor + 2048, current.size());
            while (cursor < end)
                expand(current[cursor++]);
            if (cursor != current.size()) continue;
            current.swap(next);
            next.clear();
            cursor = 0;
            ++distance;
        }
        std::vector<int>().swap(current);
        std::vector<int>().swap(next);
        ready = true;
        return true;
    }
};

template<PieceType First, PieceType Second = KNIGHT>
MinorMateDistances<First, Second>& minor_pair() {
    static MinorMateDistances<First, Second> table{};
    return table;
}

// Solve wins for each side separately. The rook can also win by capturing
// the knight and resetting the clock. Knight wins are rare, but the rook
// can block its own king's escape and allow a knight mate.
template<bool RookWins>
struct RookKnightDistances {
    static constexpr int Count = MinorViews.Count * SQUARE_NB * SQUARE_NB * SQUARE_NB * 2;
    static constexpr int EscapeBase = 128;
    static_assert(Rules::DrawHalfMoves + 1 < EscapeBase);
    std::conditional_t<RookWins, std::vector<uint8_t>, std::unordered_map<int, uint8_t>> plies;
    std::vector<int> current, next;
    int initialized = 0;
    int distance = 0;
    size_t cursor = 0;
    bool ready = false;

    static int index(int slot, Square king, Square defender, Square knight, bool attacking) {
        return (((slot * SQUARE_NB + king) * SQUARE_NB + defender) * SQUARE_NB + knight) * 2 + attacking;
    }

    static int key(Square rook, Square king, Square defender, Square knight, bool attacking) {
        const auto& view = MinorViews.squares[MinorViews.orientation[rook]];
        return index(MinorViews.slot[rook], view[king], view[defender], view[knight], attacking);
    }

    int probe(Square rook, Square king, Square defender, Square knight, bool attacking) const {
        int slot = key(rook, king, defender, knight, attacking);
        if constexpr (RookWins)
            return plies[slot] < EscapeBase ? plies[slot] - 1 : -1;
        else
        {
            auto entry = plies.find(slot);
            return entry != plies.end() && entry->second < EscapeBase ? entry->second - 1 : -1;
        }
    }

    static int knight_replies(Square rook, Square king, Square defender, Square knight) {
        // Capturing the rook (with either piece) is a draw and counts as an
        // escape: there is no winning successor to subtract that reply.
        Bitboard kingMoves = attacks_bb<KING>(defender) & ~(attacks_bb<KING>(king) | king | knight);
        kingMoves &= ~attacks_bb<ROOK>(rook, king | knight);
        Bitboard knightMoves = attacks_bb<KNIGHT>(knight) & ~(king | defender);
        if (attacks_bb<ROOK>(rook, square_bb(king)) & defender)
            knightMoves &= between_bb(rook, defender) | rook;
        return popcount(kingMoves) + popcount(knightMoves);
    }

    static int rook_replies(Square rook, Square king, Square defender, Square knight) {
        Bitboard knightAttacks = attacks_bb<KNIGHT>(knight);
        Bitboard kingMoves = attacks_bb<KING>(king) & ~(attacks_bb<KING>(defender) | defender | rook | knightAttacks);
        Bitboard rookMoves = attacks_bb<ROOK>(rook, king | defender | knight) & ~(king | defender);
        if (knightAttacks & king)
            rookMoves &= square_bb(knight);
        return popcount(kingMoves) + popcount(rookMoves);
    }

    void seed(int slot, Square king) {
        Square rook = MinorViews.anchors[slot];
        if (king == rook) return;
        Bitboard kingZone = attacks_bb<KING>(king) | king;
        Bitboard rookRay = attacks_bb<ROOK>(rook, square_bb(king));
        const auto& rookMate = mating_piece_table<ROOK>().plies;
        for (Bitboard knights = AllSquares & ~(king | rook); knights;)
        {
            Square knight = pop_lsb(&knights);
            Bitboard rookChecks = attacks_bb<ROOK>(rook, king | knight);
            Bitboard defenders = AllSquares & ~(kingZone | rook | knight);
            bool knightCheck = attacks_bb<KNIGHT>(knight) & king;
            if constexpr (!RookWins)
            {
                if (!knightCheck) continue;
                defenders &= ~rookChecks;
                while (defenders)
                {
                    Square defender = pop_lsb(&defenders);
                    if (rook_replies(rook, king, defender, knight)) continue;
                    int entry = index(slot, king, defender, knight, true);
                    plies[entry] = 1;
                    current.push_back(entry);
                }
                continue;
            }
            if (!knightCheck)
            {
                Bitboard checked = defenders & rookChecks;
                while (checked)
                {
                    Square defender = pop_lsb(&checked);
                    if (knight_replies(rook, king, defender, knight)) continue;
                    int entry = index(slot, king, defender, knight, false);
                    plies[entry] = 1;
                    current.push_back(entry);
                }
            }
            if (!((rookRay | kingZone) & knight)) continue;
            defenders &= ~rookChecks;
            while (defenders)
            {
                Square defender = pop_lsb(&defenders);
                bool kingTakes = (kingZone & knight) && !(attacks_bb<KING>(defender) & knight)
                              && rookMate[mate_index(knight, rook, defender, false)] <= Rules::DrawHalfMoves;
                bool rookTakes = (rookRay & knight) && !(between_bb(rook, knight) & defender)
                              && rookMate[mate_index(king, knight, defender, false)] <= Rules::DrawHalfMoves;
                if (kingTakes || rookTakes)
                {
                    int entry = index(slot, king, defender, knight, true);
                    plies[entry] = 2;
                    next.push_back(entry);
                }
            }
        }
    }

    void parent(int slot, Square king, Square defender, Square knight, bool attacking) {
        int entry = index(slot, king, defender, knight, attacking);
        auto& state = plies[entry];
        Square rook = MinorViews.anchors[slot];
        if (state && state < EscapeBase) return;
        if (attacking != RookWins)
        {
            if (!state)
                state = EscapeBase + (RookWins ? knight_replies(rook, king, defender, knight)
                                               : rook_replies(rook, king, defender, knight));
            if (state <= EscapeBase || --state != EscapeBase) return;
        }
        state = distance + 2;
        next.push_back(entry);

        if (int(file_of(rook)) == int(rank_of(rook)))
        {
            // Keep both orientations to enumerate every reverse move.
            const auto& transpose = MinorViews.squares[4];
            int mirror = index(slot, transpose[king], transpose[defender], transpose[knight], attacking);
            if (mirror != entry)
            {
                assert(!plies[mirror] || plies[mirror] >= EscapeBase);
                plies[mirror] = distance + 2;
                next.push_back(mirror);
            }
        }
    }

    void expand(int entry) {
        bool attacking = entry % 2;
        entry /= 2;
        Square knight = Square(entry % SQUARE_NB);
        entry /= SQUARE_NB;
        Square defender = Square(entry % SQUARE_NB);
        entry /= SQUARE_NB;
        Square king = Square(entry % SQUARE_NB);
        int slot = entry / SQUARE_NB;
        Square rook = MinorViews.anchors[slot];
        Bitboard kingZone = attacks_bb<KING>(king) | king;
        Bitboard defenderZone = attacks_bb<KING>(defender) | defender;
        Bitboard knightChecks = attacks_bb<KNIGHT>(king);

        if (attacking)
        {
            Bitboard from = attacks_bb<KNIGHT>(knight) & ~(king | defender | rook | knightChecks);
            while (from) parent(slot, king, defender, pop_lsb(&from), false);
            if (!(knightChecks & knight))
            {
                from = attacks_bb<KING>(defender) & ~(kingZone | rook | knight);
                while (from) parent(slot, king, pop_lsb(&from), knight, false);
            }
            return;
        }

        Bitboard kingFrom = attacks_bb<KING>(king) & ~(defenderZone | rook | knight);
        while (kingFrom)
        {
            Square from = pop_lsb(&kingFrom);
            if (!(attacks_bb<ROOK>(rook, from | knight) & defender))
                parent(slot, from, defender, knight, true);
        }
        Bitboard rookFrom = attacks_bb<ROOK>(rook, king | defender | knight)
                           & ~(king | defender | knight | attacks_bb<ROOK>(defender, king | knight));
        while (rookFrom)
        {
            Square from = pop_lsb(&rookFrom);
            const auto& view = MinorViews.squares[MinorViews.orientation[from]];
            parent(MinorViews.slot[from], view[king], view[defender], view[knight], true);
        }
    }

    bool prepare(const std::function<bool()>& interrupted) {
        if (ready) return true;
        if constexpr (RookWins)
        {
            if (!mating_piece_table<ROOK>().prepare(interrupted)) return false;
            if (plies.empty())
            {
                if (interrupted()) return false;
                plies.resize(Count);
            }
        }
        while (initialized < MinorViews.Count * SQUARE_NB)
        {
            if (interrupted()) return false;
            seed(initialized / SQUARE_NB, Square(initialized % SQUARE_NB));
            ++initialized;
        }
        while (distance < Rules::DrawHalfMoves && (!current.empty() || !next.empty()))
        {
            if (interrupted()) return false;
            size_t end = std::min(cursor + 2048, current.size());
            while (cursor < end) expand(current[cursor++]);
            if (cursor != current.size()) continue;
            current.swap(next);
            next.clear();
            cursor = 0;
            ++distance;
        }
        std::vector<int>().swap(current);
        std::vector<int>().swap(next);
        ready = true;
        return true;
    }
};

template<bool RookWins>
RookKnightDistances<RookWins>& rook_knight() {
    static RookKnightDistances<RookWins> table{};
    return table;
}

bool rook_vs_knight(const Position& pos) {
    return pos.count<ALL_PIECES>() == 4 && pos.count<ROOK>() == 1 && pos.count<KNIGHT>() == 1
        && color_of(pos.piece_on(lsb(pos.pieces(ROOK)))) != color_of(pos.piece_on(lsb(pos.pieces(KNIGHT))));
}

} // namespace

bool Endgame::covers(const Position& pos) {
    // The tables cover ordinary moves between positions with nonadjacent
    // kings. Castling and a pending coronation must go through search.
    if (pos.pending() || pos.can_castle(ANY_CASTLING)
        || distance(pos.square<KING>(WHITE), pos.square<KING>(BLACK)) <= 1)
        return false;
    if (pos.count<ALL_PIECES>() == 3)
        return mating_pieces(pos) || (pos.pieces(PAWN) & ~(Rank1BB | Rank10BB));
    if (rook_vs_knight(pos)) return true;
    if (pos.count<ALL_PIECES>() != 4 || pos.count<BISHOP>() + pos.count<KNIGHT>() != 2
        || (pos.count<ALL_PIECES>(WHITE) != 1 && pos.count<ALL_PIECES>(BLACK) != 1))
        return false;
    Bitboard bishops = pos.pieces(BISHOP);
    return pos.count<KNIGHT>() || opposite_colors(lsb(bishops), msb(bishops));
}

bool Endgame::prepare(const Position& pos, const std::function<bool()>& interrupted) {
    if (rook_vs_knight(pos))
        return rook_knight<true>().prepare(interrupted) && rook_knight<false>().prepare(interrupted);
    if (pos.count<ALL_PIECES>() == 4)
    {
        if (!pos.pieces(KNIGHT)) return minor_pair<BISHOP, BISHOP>().prepare(interrupted);
        if (pos.pieces(BISHOP)) return minor_pair<BISHOP>().prepare(interrupted);
        return minor_pair<KNIGHT>().prepare(interrupted);
    }
    if (pos.pieces(PAWN)) return pawn_distances().prepare(interrupted);
    if (pos.pieces(QUEEN)) return mating_piece_table<QUEEN>().prepare(interrupted);
    if (pos.pieces(ROOK)) return mating_piece_table<ROOK>().prepare(interrupted);
    return mating_piece_table<PRINCE>().prepare(interrupted);
}

Endgame::TradeTables Endgame::prepare_trades(const Position& pos,
                                            const std::function<bool()>& interrupted) {
    TradeTables tables;
    if (pos.pieces(QUEEN, PAWN) || pos.pending())
        tables[QUEEN] = mating_piece_table<QUEEN>().prepare(interrupted);
    if (pos.pieces(ROOK, PAWN))
        tables[ROOK] = mating_piece_table<ROOK>().prepare(interrupted);
    if (pos.pieces(PRINCE, PRINCESS))
        tables[PRINCE] = mating_piece_table<PRINCE>().prepare(interrupted);
    return tables;
}

Value Endgame::probe_trade(const Position& pos, int ply, const TradeTables& tables) {
    if (!mating_pieces(pos) || !covers(pos) || ply > MAX_PLY - Rules::DrawHalfMoves)
        return VALUE_NONE;
    PieceType type = pos.pieces(QUEEN) ? QUEEN : pos.pieces(ROOK) ? ROOK : PRINCE;
    return tables[type] ? score(pos, ply) : VALUE_NONE;
}

Value Endgame::score(const Position& pos, int ply) {
    if (rook_vs_knight(pos))
    {
        Square rook = lsb(pos.pieces(ROOK));
        Color strong = color_of(pos.piece_on(rook));
        bool attacking = pos.side_to_move() == strong;
        Square king = pos.square<KING>(strong);
        Square defender = pos.square<KING>(~strong);
        Square knight = pos.square<KNIGHT>(~strong);
        int remaining = Rules::DrawHalfMoves - pos.rule50_count();
        int plies = rook_knight<true>().probe(rook, king, defender, knight, attacking);
        if (plies >= 0 && plies <= remaining)
        {
            if (!plies) return mated_in(ply);
            Value win = VALUE_KNOWN_WIN + Rules::DrawHalfMoves - plies;
            return attacking ? win : -win;
        }
        plies = rook_knight<false>().probe(rook, king, defender, knight, attacking);
        if (plies < 0 || plies > remaining) return VALUE_DRAW;
        return attacking ? mated_in(ply + plies) : mate_in(ply + plies);
    }

    if (pos.count<ALL_PIECES>() == 4)
    {
        Bitboard minors = pos.pieces(BISHOP, KNIGHT);
        Square first = pos.pieces(BISHOP) ? lsb(pos.pieces(BISHOP)) : lsb(minors);
        Square second = lsb(minors ^ square_bb(first));
        Color strong = color_of(pos.piece_on(first));
        bool attacking = pos.side_to_move() == strong;
        Square king = pos.square<KING>(strong);
        Square defender = pos.square<KING>(~strong);
        int plies = !pos.pieces(KNIGHT) ? minor_pair<BISHOP, BISHOP>().probe(first, king, second, defender, attacking)
                  : pos.pieces(BISHOP) ? minor_pair<BISHOP>().probe(first, king, second, defender, attacking)
                                       : minor_pair<KNIGHT>().probe(first, king, second, defender, attacking);
        if (plies < 0 || plies > Rules::DrawHalfMoves - pos.rule50_count()) return VALUE_DRAW;
        return attacking ? mate_in(ply + plies) : mated_in(ply + plies);
    }

    if (pos.pieces(PAWN))
    {
        Square pawn = lsb(pos.pieces(PAWN));
        Color strong = color_of(pos.piece_on(pawn));
        bool attacking = pos.side_to_move() == strong;
        pawn = relative_square(strong, pawn);
        Square king = relative_square(strong, pos.square<KING>(strong));
        Square defender = relative_square(strong, pos.square<KING>(~strong));
        int plies = pawn_distances().probe(king, pawn, defender, attacking);
        if (plies > Rules::DrawHalfMoves - pos.rule50_count()) return VALUE_DRAW;
        if (plies == 0) return mated_in(ply);
        // Prefer a winning push over a king move; otherwise get closer to
        // the next push. This is a known win, not a distance to checkmate.
        Value win = VALUE_KNOWN_WIN + (rank_of(pawn) + 1) * (Rules::DrawHalfMoves + 1) - plies;
        return attacking ? win : -win;
    }

    Bitboard pieces = mating_pieces(pos);
    if (!pieces) return VALUE_DRAW;

    Square piece = lsb(pieces);
    Color strong = color_of(pos.piece_on(piece));
    bool attacking = pos.side_to_move() == strong;
    Square king = pos.square<KING>(strong);
    Square defender = pos.square<KING>(~strong);
    int key = mate_index(king, piece, defender, attacking);
    int plies = mating_piece_plies(type_of(pos.piece_on(piece)))[key];
    if (plies > Rules::DrawHalfMoves - pos.rule50_count()) return VALUE_DRAW;
    return attacking ? mate_in(ply + plies) : mated_in(ply + plies);
}
