#include "rules.h"
#include "movegen.h"
#include <algorithm>
#include <cctype>
#include <charconv>
#include <cstdint>
#include <string_view>
#include <system_error>

namespace Rules {
using std::string;

// Position::set assumes a trusted, single-space separated FEN. In particular
// its K/Q rook scans are unbounded when the named rook is missing.
bool valid_fen(std::string_view fen) {
    if (fen.size() > 160) return false;
    std::string_view fields[7];
    size_t pos = 0;
    for (int i = 0; i < 7; ++i) {
        if (i) {
            if (pos >= fen.size() || fen[pos] != ' ') return false;
            ++pos;
        }
        const size_t start = pos;
        while (pos < fen.size() && fen[pos] != ' ') ++pos;
        fields[i] = fen.substr(start, pos - start);
        if (fields[i].empty()) return false;
    }
    if (pos != fen.size()) return false;
    const auto board = fields[0], turn = fields[1], castle = fields[2],
               rights = fields[3], ep = fields[4], half = fields[5], full = fields[6];
    if (turn != "w" && turn != "b") return false;
    auto parse_count = [](std::string_view n, bool nonzero) {
        if (n.size() > 8) return false;
        uint32_t value;
        const char* first = n.data();
        const char* last = first + n.size();
        const auto [end, ec] = std::from_chars(first, last, value);
        return ec == std::errc{} && end == last && (!nonzero || value != 0);
    };
    if (!parse_count(half, false) || !parse_count(full, true)) return false;
    char ranks[10][10] = {};
    int rank = 9, rowLen = 0, counts[128] = {}, totals[2] = {};
    for (unsigned char c : board) {
        if (c == '/') {
            if (rowLen != 10 || !rank) return false;
            --rank;
            rowLen = 0;
        } else if (c >= '1' && c <= '9') {
            int n = c-'0';
            if (rowLen + n > 10) return false;
            std::fill_n(ranks[rank] + rowLen, n, '.');
            rowLen += n;
        } else {
            if (std::string_view("PNBRSQTKpnbrsqtk").find(c) == std::string_view::npos
                || ++totals[!!std::islower(c)] > 20) return false;
            ++counts[c];
            if (std::toupper(c) == 'P' && (rank == 0 || rank == 9)) return false;
            if (rowLen == 10) return false;
            ranks[rank][rowLen++] = c;
        }
    }
    if (rank || rowLen != 10) return false;
    if (rights != "-" && rights != "S" && rights != "s" && rights != "Ss") return false;
    for (int d : {0, 'a'-'A'}) {
        if (counts['K'+d] != 1 || counts['T'+d] > 1 || counts['S'+d] > 1
            || counts['P'+d] > 10 || (rights.find(char('S'+d)) != std::string_view::npos && !counts['S'+d]))
            return false;
        int promotions = 0;
        for (int c : {'N','R','B','Q'})
            promotions += std::max(0, counts[c+d] - (c == 'Q' ? 1 : 2));
        if (promotions + counts['P'+d] > 10) return false;
        std::string_view row(ranks[d ? 9 : 0], 10);
        auto king = row.find(char('K'+d));
        bool seen[2] = {};
        if (castle != "-") for (unsigned char c : castle) {
            if (std::string_view("ABCDEFGHIJKQabcdefghijkq").find(c) == std::string_view::npos) return false;
            if (!!std::islower(c) != !!d) continue;
            int tag = c-d;
            size_t rook = tag == 'K' ? row.rfind(char('R'+d)) : tag == 'Q' ? row.find(char('R'+d)) : tag-'A';
            if (king >= 10 || rook >= 10 || row[rook] != char('R'+d)
                || (tag == 'K' && rook < king) || (tag == 'Q' && rook > king)
                || seen[rook > king]) return false;
            seen[rook > king] = true;
        }
    }
    if (ep != "-") {
        if (ep.size() != 4 || ep[0] < 'a' || ep[0] > 'j' || ep[0] != ep[2]) return false;
        int from = ep[1]-'1', to = ep[3]-'1', f = ep[0]-'a', step = turn == "w" ? -1 : 1;
        int start = step == 1 ? from : 9-from, dist = (to-from)*step;
        if (!((start == 1 && (dist == 2 || dist == 3)) || (start == 2 && dist == 2))
            || ranks[to][f] != (step == 1 ? 'P' : 'p')) return false;
        for (int r = from; r != to; r += step) if (ranks[r][f] != '.') return false;
    }
    return true;
}

Result adjudicate(const Position& p, bool hasMoves, bool allowPastInsufficientMaterial) {
    if (p.pending()) return Result::Live;
    if (!allowPastInsufficientMaterial && p.pieces() == p.pieces(KING))
        return Result::InsufficientMaterial;
    if (!hasMoves) return p.is_mate_if_no_moves() ? Result::Mate : Result::Stalemate;
    return p.rule50_count() >= DrawHalfMoves ? Result::Fifty : Result::Live;
}

Inspection inspect(const Position& p, bool allowPastInsufficientMaterial) {
    Inspection out;
    if (p.pending()) out.legal = {Choice::Accept, Choice::Decline};
    else {
        MoveList<LEGAL> moves(p);
        out.result = adjudicate(p, moves.size(), allowPastInsufficientMaterial);
        if (out.result == Result::Live)
            for (auto& m : moves) out.legal.emplace_back(m.move);
    }
    return out;
}

Undo choose(Position& p, Choice choice, StateInfo& state) {
    bool accept = choice == Choice::Accept;
    Square s = accept ? p.square<PRINCESS>(p.side_to_move()) : SQ_NONE;
    return {p.resolve_choice(accept, state), s};
}

bool apply(Position& p, const Action& action, StateInfo& state, Undo& saved, bool allowPastInsufficientMaterial) {
    auto legal = inspect(p, allowPastInsufficientMaterial).legal;
    if (std::find(legal.begin(), legal.end(), action) == legal.end()) return false;
    if (auto m = std::get_if<Move>(&action)) p.do_move(*m, state);
    else saved = choose(p, std::get<Choice>(action), state);
    return true;
}

void undo(Position& p, const Action& action, Undo saved) {
    if (auto m = std::get_if<Move>(&action)) p.undo_move(*m);
    else p.undo_choice(saved.pending, saved.crowned);
}

string notation(const Action& action) {
    if (auto m = std::get_if<Move>(&action)) {
        auto square = [](Square s) {
            return char('a'+file_of(s)) + std::to_string(1+rank_of(s));
        };
        string text = square(from_sq(*m)) + square(to_sq(*m));
        if (type_of(*m) == PROMOTION) text += " pnbrsqtk"[promotion_type(*m)];
        return text;
    }
    return std::get<Choice>(action) == Choice::Accept ? "accept" : "decline";
}
}
