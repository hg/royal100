#include "codec.h"
#include "rules.h"
#include "movegen.h"
#include "json11.hpp" // Dropbox json11 v1.0.0 (MIT)
#include "thread.h"
#include "uci.h"
#include <iostream>

#ifndef BUILD_ID
#define BUILD_ID "local"
#endif

namespace Rules {
using json11::Json;
using Object = Json::object;
using std::string;

namespace {
Json piece(Piece p) {
    return p == NO_PIECE ? Json() : Json(string(1, " PNBRSQTK        pnbrsqtk"[p]));
}

struct Replay {
    Position pos;
    StateListPtr history = std::make_unique<std::deque<StateInfo>>(1);
    Json pending, record;

    bool verify() {
        if (hasLegalMove(pos) != bool(MoveList<LEGAL>(pos).size())) return false;
        auto original = snapshot();
        auto key = pos.key();
        for (auto action : inspect(pos).legal) {
            StateInfo next;
            Undo saved;
            if (!apply(pos, action, next, saved)) return false;
            Position fresh;
            StateInfo state;
            fresh.set(pos.fen(), &state, Threads.main());
            bool same = hasLegalMove(pos) == bool(MoveList<LEGAL>(pos).size())
                && fresh.fen() == pos.fen() && fresh.checkers() == pos.checkers()
                && fresh.material_key() == pos.material_key() && fresh.pawn_key() == pos.pawn_key()
                && fresh.non_pawn_material() == pos.non_pawn_material()
                && fresh.psq_score() == pos.psq_score()
                && (pos.pending() ? fresh.key() != pos.key()
                    : fresh.key() == pos.key() && inspect(fresh).legal == inspect(pos).legal);
            for (Color c : {WHITE, BLACK})
                same &= fresh.blockers_for_king(c) == pos.blockers_for_king(c)
                     && fresh.pinners(c) == pos.pinners(c);
            undo(pos, action, saved);
            if (!same || key != pos.key() || snapshot() != original) return false;
        }
        return true;
    }

    bool append(const Json& token, bool allowPastInsufficientMaterial = false) {
        auto legal = inspect(pos, allowPastInsufficientMaterial).legal;
        for (auto& action : legal) {
            if (notation(action) != token.string_value()) continue;
            string before = pos.fen();
            Json moving;
            if (auto m = std::get_if<Move>(&action)) moving = piece(pos.moved_piece(*m));
            Undo saved;
            history->emplace_back();
            if (!apply(pos, action, history->back(), saved, allowPastInsufficientMaterial)) return false;
            pending = pos.pending() ? Json(Object{{"before",before},{"capture",token}}) : Json();
            Object data{{"action",token}};
            if (auto m = std::get_if<Move>(&action)) {
                data["moving"] = moving;
                data["captured"] = piece(pos.captured_piece());
                if (type_of(*m) == PROMOTION) data["promotion"] = string(1, notation(action).back());
                if (type_of(*m) == CASTLING) data["castle"] = UCI::move(*m);
            }
            record = data;
            return true;
        }
        return false;
    }

    bool load(const Json& base) {
        const auto& fen = base["fen"].string_value();
        if (!valid_fen(fen)) return false;
        const auto& context = base["pending"];
        if (context.is_null()) pos.set(fen, &history->back(), Threads.main());
        else {
            const auto& before = context["before"].string_value();
            if (!valid_fen(before) || context.object_items().size() != 2) return false;
            pos.set(before, &history->back(), Threads.main());
            if (!append(context["capture"]) || !pos.pending()) return false;
            Position expected;
            StateInfo state;
            expected.set(fen, &state, Threads.main());
            if (expected.fen() != pos.fen()) return false;
        }
        return true;
    }

    Json snapshot() const {
        auto info = inspect(pos);
        Json::array legal, checkers;
        for (auto& a : info.legal) legal.emplace_back(notation(a));
        for (auto b = pos.checkers(); b;) checkers.emplace_back(UCI::square(pop_lsb(&b)));
        Json result;
        switch (info.result) {
        case Result::Live:
            break;
        case Result::Mate:
            result = Object{{"state","Win"},{"side",pos.side_to_move()==WHITE?"black":"white"},{"reason","Mate"}};
            break;
        case Result::Stalemate:
            result = Object{{"state","Draw"},{"reason","Stalemate"}};
            break;
        case Result::Fifty:
            result = Object{{"state","Draw"},{"reason","FiftyMoves"}};
            break;
        case Result::InsufficientMaterial:
            result = Object{{"state","Draw"},{"reason","InsufficientMaterial"}};
            break;
        }
        return Object{{"fen",pos.fen()},{"turn",pos.side_to_move()==WHITE?"white":"black"},
            {"halfMoves",pos.rule50_count()},{"checkers",checkers},{"pending",pending},
            {"legal",legal},{"result",result},{"record",record}};
    }
};
}

string request(const string& line, Position* root, StateListPtr* history) {
    string error;
    Json req = Json::parse(line, error);
    auto id = req["id"].string_value();
    auto op = req["op"].string_value();
    auto fail = [&](string code, int index = -1) {
        Object reply{{"id",id},{"code",code}};
        if (index >= 0) reply["index"] = index;
        return Json(reply).dump();
    };
    if (!error.empty() || id.empty() || id.size() > 128) return fail("invalid_request");
    static std::unique_ptr<Replay> staged;
    static string stagedId;
    if (op == "install" && root && history) {
        if (!staged || req["verified"].string_value() != stagedId) return fail("invalid_history");
        *history = std::move(staged->history);
        root->copy_root(staged->pos, (*history)->back(), Threads.main());
        staged.reset();
        return Json(Object{{"id",id},{"installed",true}}).dump();
    }
    if (op != "inspect" && op != "apply" && op != "replay" && op != "verify") return fail("invalid_request");
    auto replay = std::make_unique<Replay>();
    if (!replay->load(req["position"])) return fail("invalid_position");
    if (op == "verify" && !replay->verify()) return fail("inconsistent_branch");
    if (op == "replay") {
        staged.reset();
        if (!req["actions"].is_array() || req["actions"].array_items().size() > 512)
            return fail("invalid_request");
        // Older saves can contain legal king moves played after the new draw point.
        bool allowPastInsufficientMaterial = req["allowPastInsufficientMaterial"].bool_value();
        Json::array states{replay->snapshot()};
        for (auto& token : req["actions"].array_items()) {
            if (!replay->append(token, allowPastInsufficientMaterial))
                return fail("illegal_action", int(states.size())-1);
            states.push_back(replay->snapshot());
        }
        if (root) {
            staged = std::move(replay);
            stagedId = id;
        }
        return Json(Object{{"id",id},{"states",std::move(states)}}).dump();
    }
    if (op == "apply" && !replay->append(req["action"])) return fail("illegal_action");
    return Json(Object{{"id",id},{"state",replay->snapshot()}}).dump();
}

void worker() {
    std::cout << Json(Object{{"protocol",1},{"buildId",BUILD_ID},{"ready",true}}).dump() << std::endl;
    string line;
    while (std::getline(std::cin,line))
        std::cout << request(line) << std::endl;
}
}
