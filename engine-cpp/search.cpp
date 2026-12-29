#include <algorithm>
#include <cassert>
#include <cmath>
#include <iostream>
#include <sstream>

#include "endgame.h"
#include "evaluate.h"
#include "misc.h"
#include "movegen.h"
#include "movepick.h"
#include "position.h"
#include "search.h"
#include "thread.h"
#include "timeman.h"
#include "uci.h"

namespace Search {

  LimitsType Limits;
}

using std::string;
using Eval::evaluate;
using namespace Search;

namespace {

  // Different node types, used as a template parameter
  enum NodeType { NonPV, PV };

  // At most two captures from a three-piece ending.
  constexpr int SparseEndgameMaxPieces = 5;
  Endgame::TradeTables tradeTables; // Set for this root before helper threads start.

  constexpr uint64_t TtHitAverageWindow     = 4096;
  constexpr uint64_t TtHitAverageResolution = 1024;

  // Razor and futility margins
  constexpr int RazorMargin = 527;
  Value futility_margin(Depth d, bool improving) {
    return Value(227 * (d - improving));
  }

  // Reductions lookup table, initialized at startup
  int Reductions[MAX_MOVES]; // [depth or moveNumber]

  Depth reduction(bool i, Depth d, int mn) {
    int r = Reductions[d] * Reductions[mn];
    return (r + 570) / 1024 + (!i && r > 1018);
  }

  constexpr int futility_move_count(bool improving, Depth depth) {
    return (3 + depth * depth) / (2 - improving);
  }

  // History and stats update bonus, based on depth
  int stat_bonus(Depth d) {
    return d > 15 ? 27 : 17 * d * d + 133 * d - 134;
  }

  // Add a small random component to draw evaluations to avoid 3fold-blindness
  Value value_draw(Thread* thisThread) {
    return VALUE_DRAW + Value(2 * (thisThread->nodes & 1) - 1);
  }

  // Breadcrumbs are used to mark nodes as being searched by a given thread
  struct Breadcrumb {
    std::atomic<Thread*> thread;
    std::atomic<Key> key;
  };
  std::array<Breadcrumb, 1024> breadcrumbs;

  template <NodeType NT>
  Value search(Position& pos, Stack* ss, Value alpha, Value beta, Depth depth, bool cutNode, bool rootNode = false);
  void update_continuation_histories(Stack* ss, Piece pc, Square to, int bonus);
  void update_quiet_stats(const Position& pos, Stack* ss, Move move, int bonus, int depth);
  void update_all_stats(const Position& pos, Stack* ss, Move bestMove, Value bestValue, Value beta, Square prevSq,
                        Move* quietsSearched, int quietCount, Move* capturesSearched, int captureCount, Depth depth);

  // perft() is our utility to verify move generation. All the leaf nodes up
  // to the given depth are generated and counted, and the sum is returned.
  template<bool Root>
  uint64_t perft(Position& pos, Depth depth) {

    StateInfo st;
    uint64_t cnt, nodes = 0;
    const bool leaf = (depth == 2);

    for (const auto& m : MoveList<LEGAL>(pos))
    {
        if (Root && depth <= 1)
            cnt = 1, nodes++;
        else
        {
            pos.do_move(m, st);
            cnt = leaf ? MoveList<LEGAL>(pos).size() : perft<false>(pos, depth - 1);
            nodes += cnt;
            pos.undo_move(m);
        }
        if constexpr (Root)
            sync_line() << UCI::move(m) << ": " << cnt;
    }
    return nodes;
  }

} // namespace


/// Search::init() is called at startup to initialize various lookup tables

void Search::init() {

  for (int i = 1; i < MAX_MOVES; ++i)
      Reductions[i] = int((24.8 + std::log(Threads.size())) * std::log(i));
}


/// Search::clear() resets search state to its initial value

void Search::clear() {

  Threads.main()->wait_for_search_finished();

  Time.availableNodes = 0;
  Threads.clear();
}


/// MainThread::search() is started when the program receives the UCI 'go'
/// command. It searches from the root position and outputs the "bestmove".

void MainThread::search() {

  if (Limits.perft)
  {
      nodes = perft<true>(rootPos, Limits.perft);
      sync_line() << "\nNodes searched: " << nodes << "\n";
      return;
  }

  Color us = rootPos.side_to_move();
  Time.init(Limits, us, rootPos.game_ply());
  const bool clocked = Limits.movetime || Limits.time[us] || Limits.use_time_management();
  const TimePoint moveBudget = Limits.movetime ? Limits.movetime : Time.optimum();
  auto interrupted = [&] {
      // Reserve time for normal search if the endgame table is still being built.
      return Threads.stop.load(std::memory_order_relaxed) || Limits.npmsec
          || (clocked && now() - Limits.startTime >= moveBudget / 2);
  };
  const bool solvedEnding = !rootMoves.empty() && Endgame::covers(rootPos)
      && Endgame::prepare(rootPos, interrupted);

  if (rootMoves.empty())
  {
      rootMoves.emplace_back(MOVE_NONE);

      sync_line() << "info depth 0 score "
                  << UCI::value(Rules::inspect(rootPos).result == Rules::Result::Mate ? -VALUE_MATE : VALUE_DRAW);
  }
  else if (solvedEnding)
  {
      for (auto& rootMove : rootMoves)
      {
          StateInfo state;
          Move move = std::get<Move>(rootMove.pv.front());
          rootPos.do_move(move, state);
          rootMove.score = -Endgame::score(rootPos, 1);
          if (rootMove.score >= VALUE_MATE_IN_MAX_PLY)
          {
              // With equally fast mates, prefer the more direct king approach.
              Square king = rootPos.square<KING>(us);
              Square defender = rootPos.square<KING>(~us);
              rootMove.tbRank = -distance<File>(king, defender) - distance<Rank>(king, defender);
          }
          else if (rootMove.score == VALUE_DRAW && rootPos.captured_piece())
              rootMove.tbRank = 1; // Take the free draw instead of waiting.
          rootPos.undo_move(move);
          rootMove.selDepth = 1;
      }
      std::stable_sort(rootMoves.begin(), rootMoves.end(), [](const RootMove& a, const RootMove& b) {
          return a.score != b.score ? a.score > b.score : a.tbRank > b.tbRank;
      });
      completedDepth = 1;
      if (Limits.searchmoves.empty() && rootMoves.front().score == VALUE_DRAW)
          sync_line() << "info string tablebase draw";
      sync_line() << UCI::pv(rootPos, 1, -VALUE_INFINITE, VALUE_INFINITE);
  }
  else
  {
      const int pieces = rootPos.count<ALL_PIECES>();
      tradeTables = pieces >= 4 && pieces <= SparseEndgameMaxPieces
                  ? Endgame::prepare_trades(rootPos, interrupted) : Endgame::TradeTables{};
      Threads.start_searching(); // start non-main threads
      Thread::search();          // main thread start searching
  }

  // When we reach the maximum depth, we can arrive here without a raise of
  // Threads.stop. However, if we are pondering or in an infinite search,
  // the UCI protocol states that we shouldn't print the best move before the
  // GUI sends a "stop" or "ponderhit" command. We therefore simply wait here
  // until the GUI sends one of those commands.

  while (!Threads.stop && (ponder || Limits.infinite))
  {} // Busy wait for a stop or a ponder reset

  // Stop the threads if not already stopped (also raise the stop if
  // "ponderhit" just reset Threads.ponder).
  Threads.stop = true;

  // Wait until all threads have finished
  Threads.wait_for_search_finished();

  // A stopped iteration can print a partial PV, even from a helper. Report
  // the main thread's completed depth and final aggregate counters separately.
  if (Limits.movetime) {
      auto elapsed = std::max<TimePoint>(Time.elapsed(), 1);
      sync_line() << "info string completed " << completedDepth << " nodes "
                  << Threads.nodes_searched() << " ms " << elapsed;
  }

  // When playing in 'nodes as time' mode, subtract the searched nodes from
  // the available ones before exiting.
  if (Limits.npmsec)
      Time.availableNodes += Limits.inc[us] - Threads.nodes_searched();

  Thread* bestThread = !solvedEnding && completedDepth && Options["MultiPV"].as_int() == 1 && !Limits.depth
                     ? Threads.get_best_thread() : this;

  bestPreviousScore = bestThread->rootMoves[0].score;

  // Send again PV info if we have a new best thread
  if (bestThread != this)
      sync_line() << UCI::pv(bestThread->rootPos, bestThread->completedDepth, -VALUE_INFINITE, VALUE_INFINITE);

  const auto& line = bestThread->rootMoves.front().pv;
  bool choice = std::holds_alternative<Rules::Choice>(line.front());
  {
      SyncLine out;
      out << (choice ? "bestchoice " : "bestmove ")
          << (line.front() == Rules::Action(MOVE_NONE) ? "(none)" : Rules::notation(line.front()));
      if (line.size() > 1 && std::holds_alternative<Move>(line[1]))
          out << (choice ? " reply " : " ponder ") << Rules::notation(line[1]);
  }
}


/// Thread::search() is the main iterative deepening loop. It calls search()
/// repeatedly with increasing depth until the allocated thinking time has been
/// consumed, the user stops the search, or the maximum search depth is reached.

void Thread::search() {

  // To allow access to (ss-7) up to (ss+2), the stack must be oversized.
  // The former is needed to allow update_continuation_histories(ss-1, ...),
  // which accesses its argument at ss-6, also near the root.
  // The latter is needed for statScores and killer initialization.
  Stack stack[MAX_PLY+10], *ss = stack+7;
  Value bestValue, alpha, beta, delta;
  Rules::Action lastBestMove = MOVE_NONE;
  Depth lastBestMoveDepth = 0;
  MainThread* mainThread = (this == Threads.main() ? Threads.main() : nullptr);
  double timeReduction = 1, totBestMoveChanges = 0;
  int iterIdx = 0;

  std::fill(ss - 7, ss + 3, Stack{});
  for (int i = 7; i > 0; i--)
      (ss-i)->continuationHistory = &Threads.continuation_history()[0][0][NO_PIECE][0]; // Use as a sentinel

  ss->pv = &lines[0];

  bestValue = delta = alpha = -VALUE_INFINITE;
  beta = VALUE_INFINITE;

  if (mainThread)
  {
      if (mainThread->bestPreviousScore == VALUE_INFINITE)
          for (int i = 0; i < 4; ++i)
              mainThread->iterValue[i] = VALUE_ZERO;
      else
          for (int i = 0; i < 4; ++i)
              mainThread->iterValue[i] = mainThread->bestPreviousScore;
  }

  std::copy(&lowPlyHistory[2][0], &lowPlyHistory.back().back() + 1, &lowPlyHistory[0][0]);
  std::fill(&lowPlyHistory[MAX_LPH - 2][0], &lowPlyHistory.back().back() + 1, 0);

  size_t multiPV = size_t(Options["MultiPV"].as_int());

  multiPV = std::min(multiPV, rootMoves.size());

  int searchAgainCounter = 0;

  // Iterative deepening loop until requested to stop or the target depth is reached
  while (   ++rootDepth < MAX_PLY
         && !Threads.stop
         && !(Limits.depth && mainThread && rootDepth > Limits.depth))
  {
      // Age out PV variability metric
      if (mainThread)
          totBestMoveChanges /= 2;

      // Save the last iteration's scores before first PV line is searched and
      // all the move scores except the (new) PV are set to -VALUE_INFINITE.
      for (RootMove& rm : rootMoves)
          rm.previousScore = rm.score;

      size_t pvFirst = 0;
      pvLast = 0;

      if (!Threads.increaseDepth)
         searchAgainCounter++;

      // MultiPV loop. We perform a full root search for each PV line
      for (pvIdx = 0; pvIdx < multiPV && !Threads.stop; ++pvIdx)
      {
          if (pvIdx == pvLast)
          {
              pvFirst = pvLast;
              for (pvLast++; pvLast < rootMoves.size(); pvLast++)
                  if (rootMoves[pvLast].tbRank != rootMoves[pvFirst].tbRank)
                      break;
          }

          // Reset UCI info selDepth for each depth and each PV line
          selDepth = 0;

          // Reset aspiration window starting size
          if (rootDepth >= 4)
          {
              Value prev = rootMoves[pvIdx].previousScore;
              delta = Value(19);
              alpha = std::max(prev - delta,-VALUE_INFINITE);
              beta  = std::min(prev + delta, VALUE_INFINITE);
          }

          // Start with a small aspiration window and, in the case of a fail
          // high/low, re-search with a bigger window until we don't fail
          // high/low anymore.
          int failedHighCnt = 0;
          while (true)
          {
              Depth adjustedDepth = std::max(1, rootDepth - failedHighCnt - searchAgainCounter);
              if (Limits.zeroDepth && rootPos.pending()) adjustedDepth = 0;
              bestValue = ::search<PV>(rootPos, ss, alpha, beta, adjustedDepth, false, true);

              // Bring the best move to the front. It is critical that sorting
              // is done with a stable algorithm because all the values but the
              // first and eventually the new best one are set to -VALUE_INFINITE
              // and we want to keep the same order for all the moves except the
              // new PV that goes to the front. Note that in case of MultiPV
              // search the already searched PV lines are preserved.
              std::stable_sort(rootMoves.begin() + pvIdx, rootMoves.begin() + pvLast);

              // If search has been stopped, we break immediately. Sorting is
              // safe because RootMoves is still valid, although it refers to
              // the previous iteration.
              if (Threads.stop)
                  break;

              // When failing high/low give some update (without cluttering
              // the UI) before a re-search.
              if (   mainThread
                  && multiPV == 1
                  && (bestValue <= alpha || bestValue >= beta)
                  && Time.elapsed() > 3000)
                  sync_line() << UCI::pv(rootPos, rootDepth, alpha, beta);

              // In case of failing low/high increase aspiration window and
              // re-search, otherwise exit the loop.
              if (bestValue <= alpha)
              {
                  beta = (alpha + beta) / 2;
                  alpha = std::max(bestValue - delta, -VALUE_INFINITE);

                  failedHighCnt = 0;
                  if (mainThread)
                      mainThread->stopOnPonderhit = false;
              }
              else if (bestValue >= beta)
              {
                  beta = std::min(bestValue + delta, VALUE_INFINITE);
                  ++failedHighCnt;
              }
              else
              {
                  ++rootMoves[pvIdx].bestMoveCount;
                  break;
              }

              delta += delta / 4 + 5;

              assert(alpha >= -VALUE_INFINITE && beta <= VALUE_INFINITE);
          }

          // Sort the PV lines searched so far and update the GUI
          std::stable_sort(rootMoves.begin() + pvFirst, rootMoves.begin() + pvIdx + 1);

          if (    mainThread
              && (Threads.stop || pvIdx + 1 == multiPV || Time.elapsed() > 3000))
              sync_line() << UCI::pv(rootPos, rootDepth, alpha, beta);
      }

      if (!Threads.stop)
          completedDepth = rootDepth;

      if (rootMoves[0].pv[0] != lastBestMove) {
         lastBestMove = rootMoves[0].pv[0];
         lastBestMoveDepth = rootDepth;
      }

      // Have we found a "mate in x"?
      if (   Limits.mate
          && bestValue >= VALUE_MATE_IN_MAX_PLY
          && VALUE_MATE - bestValue <= 2 * Limits.mate)
          Threads.stop = true;

      if (!mainThread)
          continue;

      // Do we have time for the next iteration? Can we stop searching now?
      if (    Limits.use_time_management()
          && !Threads.stop
          && !mainThread->stopOnPonderhit)
      {
          double fallingEval = (296 + 6 * (mainThread->bestPreviousScore - bestValue)
                                    + 6 * (mainThread->iterValue[iterIdx] - bestValue)) / 725.0;
          fallingEval = std::clamp(fallingEval, 0.5, 1.5);

          // If the bestMove is stable over several iterations, reduce time accordingly
          timeReduction = lastBestMoveDepth + 10 < completedDepth ? 1.92 : 0.95;
          double reduction = (1.47 + mainThread->previousTimeReduction) / (2.22 * timeReduction);

          // Use part of the gained time from a previous stable move for the current move
          for (const auto& th : Threads)
          {
              totBestMoveChanges += th->bestMoveChanges;
              th->bestMoveChanges = 0;
          }
          double bestMoveInstability = 1 + totBestMoveChanges / Threads.size();

          double totalTime = rootMoves.size() == 1 ? 0 :
                             Time.optimum() * fallingEval * reduction * bestMoveInstability;

          // Stop the search if we have exceeded the totalTime, at least 1ms search
          if (Time.elapsed() > totalTime)
          {
              // If we are allowed to ponder do not stop the search now but
              // keep pondering until the GUI sends "ponderhit" or "stop".
              if (mainThread->ponder)
                  mainThread->stopOnPonderhit = true;
              else
                  Threads.stop = true;
          }
          else if (   Threads.increaseDepth
                   && !mainThread->ponder
                   && Time.elapsed() > totalTime * 0.56)
                   Threads.increaseDepth = false;
          else
                   Threads.increaseDepth = true;
      }

      mainThread->iterValue[iterIdx] = bestValue;
      iterIdx = (iterIdx + 1) & 3;
  }

  if (!mainThread)
      return;

  mainThread->previousTimeReduction = timeReduction;
}


namespace {

  // Choices replace the current state, retaining side, ply, depth and the
  // previous real move. A resolved branch can never dispatch as a root.
  template <NodeType NT>
  Value choices(Position& pos, Stack* ss, Value alpha, Value beta, Depth depth, bool cutNode, bool root) {
    Thread& th = *pos.this_thread();
    Stack saved = *ss;
    Value best = -VALUE_INFINITE;
    for (auto choice : {Rules::Choice::Accept, Rules::Choice::Decline}) {
        RootMove* candidate = nullptr;
        if (root) {
            auto end = th.rootMoves.begin() + th.pvLast;
            auto it = std::find(th.rootMoves.begin() + th.pvIdx, end, choice);
            if (it == end) continue;
            candidate = &*it;
        }
        StateInfo resolved;
        auto undo = Rules::choose(pos, choice, resolved);
        auto& child = th.choiceLines[ss->ply];
        ss->pv = NT == PV ? &child : nullptr;
        Value score = search<NT>(pos, ss, alpha, beta, depth, cutNode);
        pos.undo_choice(undo.pending, undo.crowned);
        *ss = saved;
        if (Threads.stop) {
            if constexpr (NT == PV)
                ss->pv->clear();
            return VALUE_ZERO;
        }
        if (candidate) {
            candidate->score = score;
            candidate->selDepth = th.selDepth;
            prepend(candidate->pv, choice, &child);
        }
        if (score > best) {
            best = score;
            if constexpr (NT == PV)
                prepend(*ss->pv, choice, &child);
        }
    }
    return best;
  }

  // Resolve captures and queen promotions before trusting the static evaluation.
  // In check there is no stand-pat value, and every legal evasion matters.
  template <NodeType NT>
  Value quiescence(Position& pos, Stack* ss, Value alpha, Value beta) {
    Thread& th = *pos.this_thread();
    if (&th == Threads.main())
        Threads.main()->check_time();
    if (Threads.stop.load(std::memory_order_relaxed))
        return value_draw(&th);

    bool inCheck = pos.checkers();
    if constexpr (NT == PV)
        th.selDepth = std::max(th.selDepth, ss->ply + 1);

    Value best = inCheck ? -VALUE_INFINITE : evaluate(pos);
    if (ss->ply >= MAX_PLY)
        return inCheck ? value_draw(&th) : best;
    if (best >= beta) return best;
    alpha = std::max(alpha, best);

    Stack* child = ss + 1;
    child->ply = ss->ply + 1;
    if constexpr (NT == PV)
        child->pv = &th.lines[child->ply];

    const PieceToHistory* history[] = { (ss-1)->continuationHistory };
    MovePicker moves(pos, MOVE_NONE, DEPTH_QS_NO_CHECKS, &th.mainHistory,
                     &th.captureHistory, history, SQ_NONE);
    for (Move move; (move = moves.next_move()) != MOVE_NONE;)
    {
        if (!pos.legal(move)) continue;
        if (!inCheck && type_of(move) == NORMAL && !pos.see_ge(move, -PawnValueMg)
            && !pos.gives_check(move))
            continue;

        ss->continuationHistory =
            &Threads.continuation_history()[inCheck][pos.capture_or_promotion(move)]
                                           [pos.moved_piece(move)][to_sq(move)];
        StateInfo state;
        pos.do_move(move, state);
        Value value = -search<NT>(pos, child, -beta, -alpha, 0, false);
        pos.undo_move(move);
        if (Threads.stop.load(std::memory_order_relaxed)) return VALUE_ZERO;

        best = std::max(best, value);
        if (value > alpha)
        {
            if constexpr (NT == PV)
                prepend(*ss->pv, move, child->pv);
            if (value >= beta) break;
            alpha = value;
        }
    }
    return best;
  }

  // search<>() is the main search function for both PV and non-PV nodes

  template <NodeType NT>
  Value search(Position& pos, Stack* ss, Value alpha, Value beta, Depth depth, bool cutNode, bool rootNode) {

    constexpr bool PvNode = NT == PV;
    if constexpr (PvNode)
        ss->pv->clear();
    if (pos.pending()) return choices<NT>(pos, ss, alpha, beta, depth, cutNode, rootNode);
    if (!rootNode) {
        auto result = Rules::adjudicate(pos, hasLegalMove(pos));
        if (result == Rules::Result::Mate) return mated_in(ss->ply);
        if (result != Rules::Result::Live) return VALUE_DRAW;
        if (tradeTables.any() && pos.count<ALL_PIECES>() == 3)
        {
            if (Value score = Endgame::probe_trade(pos, ss->ply, tradeTables); score != VALUE_NONE)
                return score;
        }
        if (pos.has_search_cycle(ss->ply)) return value_draw(pos.this_thread());
    }
    if (depth <= 0) {
        // An explicit depth-zero coronation probe only scores the choices.
        if (ss->ply == 0) return evaluate(pos);
        return quiescence<NT>(pos, ss, alpha, beta);
    }

    assert(-VALUE_INFINITE <= alpha && alpha < beta && beta <= VALUE_INFINITE);
    assert(PvNode || (alpha == beta - 1));
    assert(0 < depth && depth < MAX_PLY);
    assert(!(PvNode && cutNode));

    Move capturesSearched[32], quietsSearched[64];
    StateInfo st;
    Move move, excludedMove = MOVE_NONE, bestMove;
    Depth extension, newDepth;
    Value bestValue, value, eval, maxValue;
    bool givesCheck, improving, didLMR, priorCapture;
    bool captureOrPromotion, doFullDepthSearch, moveCountPruning,
         singularQuietLMR;
    Piece movedPiece;
    int moveCount, captureCount, quietCount;

    // Step 1. Initialize node
    Thread* thisThread = pos.this_thread();
    ss->inCheck = pos.checkers();
    priorCapture = pos.captured_piece();
    Color us = pos.side_to_move();
    moveCount = captureCount = quietCount = ss->moveCount = 0;
    bestValue = -VALUE_INFINITE;
    maxValue = VALUE_INFINITE;

    // Check for the available remaining time
    if (thisThread == Threads.main())
        static_cast<MainThread*>(thisThread)->check_time();

    // Used to send selDepth info to GUI (selDepth counts from 1, ply from 0)
    if (PvNode && thisThread->selDepth < ss->ply + 1)
        thisThread->selDepth = ss->ply + 1;

    if (!rootNode)
    {
        // Step 2. Check for aborted search and immediate draw
        if (   Threads.stop.load(std::memory_order_relaxed)
            || ss->ply >= MAX_PLY)
            return (ss->ply >= MAX_PLY && !ss->inCheck) ? evaluate(pos)
                                                        : value_draw(pos.this_thread());

        // Step 3. Mate distance pruning. Even if we mate at the next move our score
        // would be at best mate_in(ss->ply+1), but if alpha is already bigger because
        // a shorter mate was found upward in the tree then there is no need to search
        // because we will never beat the current alpha. Same logic but with reversed
        // signs applies also in the opposite condition of being mated instead of giving
        // mate. In this case return a fail-high score.
        alpha = std::max(mated_in(ss->ply), alpha);
        beta = std::min(mate_in(ss->ply+1), beta);
        if (alpha >= beta)
            return alpha;
    }

    assert(0 <= ss->ply && ss->ply < MAX_PLY);

    (ss+1)->ply = ss->ply + 1;
    (ss+1)->excludedMove = bestMove = MOVE_NONE;
    (ss+2)->killers[0] = (ss+2)->killers[1] = MOVE_NONE;
    Square prevSq = to_sq((ss-1)->currentMove);

    // Initialize statScore to zero for the grandchildren of the current position.
    // So statScore is shared between all grandchildren and only the first grandchild
    // starts with statScore = 0. Later grandchildren start with the last calculated
    // statScore of the previous grandchild. This influences the reduction rules in
    // LMR which are based on the statScore of parent position.
    if (rootNode)
        (ss+4)->statScore = 0;
    else
        (ss+2)->statScore = 0;

    CapturePieceToHistory& captureHistory = thisThread->captureHistory;

    // Step 6. Static evaluation of the position
    if (ss->inCheck)
    {
        // Skip early pruning when in check
        ss->staticEval = eval = VALUE_NONE;
        improving = false;
        goto moves_loop;
    }
    else
    {
        if ((ss-1)->currentMove != MOVE_NULL)
        {
            int bonus = -(ss-1)->statScore / 512;

            ss->staticEval = eval = evaluate(pos) + bonus;
        }
        else
            ss->staticEval = eval = -(ss-1)->staticEval + 2 * Tempo;
    }

    improving =  (ss-2)->staticEval == VALUE_NONE ? (ss->staticEval > (ss-4)->staticEval
              || (ss-4)->staticEval == VALUE_NONE) : ss->staticEval > (ss-2)->staticEval;


    // Step 8. Futility pruning: child node (~50 Elo)
    if (   !PvNode
        &&  depth < 6
        &&  eval - futility_margin(depth, improving) >= beta
        &&  eval < VALUE_KNOWN_WIN) // Do not return unproven wins
        return eval;

moves_loop: // When in check, search starts from here

    const PieceToHistory* contHist[] = { (ss-1)->continuationHistory, (ss-2)->continuationHistory,
                                          nullptr                   , (ss-4)->continuationHistory,
                                          nullptr                   , (ss-6)->continuationHistory };

    Move countermove = thisThread->counterMoves[pos.piece_on(prevSq)][prevSq];

    MovePicker mp(pos, MOVE_NONE, depth, &thisThread->mainHistory,
                                      &thisThread->lowPlyHistory,
                                      &captureHistory,
                                      contHist,
                                      countermove,
                                      ss->killers,
                                      ss->ply);

    value = bestValue;
    singularQuietLMR = moveCountPruning = false;

    // Step 12. Loop through all pseudo-legal moves until no moves remain
    // or a beta cutoff occurs.
    while ((move = mp.next_move(moveCountPruning)) != MOVE_NONE)
    {
      assert(is_ok(move));

      if (move == excludedMove)
          continue;

      // At root obey the "searchmoves" option and skip moves not listed in Root
      // Move List. As a consequence any illegal move is also skipped. In MultiPV
      // mode we also skip PV moves which have been already searched and those
      // of lower "TB rank" if we are in a TB root position.
      if (rootNode && !std::count(thisThread->rootMoves.begin() + thisThread->pvIdx,
                                  thisThread->rootMoves.begin() + thisThread->pvLast, move))
      {
          continue;
      }

      // Count only legal moves toward the pruning threshold.
      if (!rootNode && !pos.legal(move))
          continue;

      ss->moveCount = ++moveCount;

      if (rootNode && (thisThread == Threads.main()) && Time.elapsed() > 3000
                   && (Time.elapsed() % 8 == 1))
          sync_line() << "info depth " << depth
                      << " currmove " << UCI::move(move)
                      << " currmovenumber " << moveCount + thisThread->pvIdx;
      if constexpr (PvNode)
          (ss+1)->pv = nullptr;

      extension = 0;
      captureOrPromotion = pos.capture_or_promotion(move);
      movedPiece = pos.moved_piece(move);
      givesCheck = pos.gives_check(move);

      // Calculate new depth for this move
      newDepth = depth - 1;

      // Step 13. Pruning at shallow depth (~200 Elo)
      // Do not prune evasions: a quiet king move may be the only way out of check.
      if (  !rootNode
          && !ss->inCheck
          && pos.non_pawn_material(us)
          && bestValue > VALUE_TB_LOSS_IN_MAX_PLY)
      {
          // Skip quiet moves if movecount exceeds our FutilityMoveCount threshold
          moveCountPruning = moveCount >= futility_move_count(improving, depth);

          // Reduced depth of the next LMR search
          int lmrDepth = std::max(newDepth - reduction(improving, depth, moveCount), 0);

          if (   !captureOrPromotion
              && !givesCheck)
          {
              // Countermoves based pruning (~20 Elo)
              if (   lmrDepth < 4 + ((ss-1)->statScore > 0 || (ss-1)->moveCount == 1)
                  && (*contHist[0])[movedPiece][to_sq(move)] < CounterMovePruneThreshold
                  && (*contHist[1])[movedPiece][to_sq(move)] < CounterMovePruneThreshold)
              {
                  continue;
              }

              // Futility pruning: parent node (~5 Elo)
              if (   lmrDepth < 6
                  && !ss->inCheck
                  && ss->staticEval + 284 + 188 * lmrDepth <= alpha
                  &&  (*contHist[0])[movedPiece][to_sq(move)]
                    + (*contHist[1])[movedPiece][to_sq(move)]
                    + (*contHist[3])[movedPiece][to_sq(move)]
                    + (*contHist[5])[movedPiece][to_sq(move)] / 2 < 28388)
              {
                  continue;
              }

              // Prune moves with negative SEE (~20 Elo)
              if (!pos.see_ge(move, Value(-(29 - std::min(lmrDepth, 17)) * lmrDepth * lmrDepth)))
              {
                  continue;
              }
          }
          else
          {
              // Capture history based pruning when the move doesn't give check
              if (   !givesCheck
                  && lmrDepth < 1
                  && captureHistory[movedPiece][to_sq(move)][type_of(pos.piece_on(to_sq(move)))] < 0)
              {
                  continue;
              }

              // Futility pruning for captures
              if (   !givesCheck
                  && lmrDepth < 6
                  && !(PvNode && abs(bestValue) < 2)
                  && PieceValue[MG][type_of(movedPiece)] >= PieceValue[MG][type_of(pos.piece_on(to_sq(move)))]
                  && !ss->inCheck
                  && ss->staticEval + 267 + 391 * lmrDepth
                     + PieceValue[MG][type_of(pos.piece_on(to_sq(move)))] <= alpha)
              {
                  continue;
              }

              // See based pruning
              if (!pos.see_ge(move, Value(-202) * depth)) // (~25 Elo)
                  continue;
          }
      } 
 
      // Step 14. Extensions

      // Check extension (~2 Elo)
      if (    givesCheck
               && (pos.is_discovery_check_on_king(~us, move) || pos.see_ge(move)))
          extension = 1;

      // Passed pawn extension
      else if (   move == ss->killers[0]
               && pos.advanced_pawn_push(move)
               && pos.pawn_passed(us, to_sq(move)))
          extension = 1;

      // Last captures extension
      else if (   PieceValue[EG][pos.captured_piece()] > PawnValueEg
               && pos.non_pawn_material() <= 2 * RookValueMg)
          extension = 1;

      // Castling extension
      if (type_of(move) == CASTLING)
          extension = 1;

      // Late irreversible move extension
      if ( pos.rule50_count() > 80
          && (captureOrPromotion || type_of(movedPiece) == PAWN))
          extension = 2;

      // Add extension to new depth
      newDepth += extension;

      // Update the current move (this must be done after singular extension search)
      ss->currentMove = move;
      ss->continuationHistory = &Threads.continuation_history()[ss->inCheck]
                                      [captureOrPromotion][movedPiece][to_sq(move)];

      if (type_of(pos.piece_on(to_sq(move))) == KING)
      {
          if (!pos.pieces(~us, PRINCE))
             std::cout << "<ERROR! TAKING A KING>" << UCI::move(move) << pos;
      }

      // Step 15. Make the move
      bool somethingBAD = pos.do_move(move, st, givesCheck);

      // Step 16. Reduced depth search (LMR, ~200 Elo). If the move fails high it will be
      // re-searched at full depth.
      // Keep full depth near a mating net in a sparse pawnless ending.
      if (    depth >= 3
          &&  moveCount > 1 + 2 * rootNode
          && !(pos.count<ALL_PIECES>() <= SparseEndgameMaxPieces && !pos.pieces(PAWN)
               && distance(pos.square<KING>(WHITE), pos.square<KING>(BLACK)) <= 2)
          && (!rootNode || thisThread->best_move_count(move) == 0)
          && (  !captureOrPromotion
              || moveCountPruning
              || ss->staticEval + PieceValue[EG][pos.captured_piece()] <= alpha
              || cutNode))
      {
          Depth r = reduction(improving, depth, moveCount);

          if (moveCountPruning)
              r++;

          // Decrease reduction if opponent's move count is high (~5 Elo)
          if ((ss-1)->moveCount > 13)
              r--;

          // Decrease reduction if ttMove has been singularly extended (~3 Elo)
          if (singularQuietLMR)
              r -= 1;

          if (!captureOrPromotion)
          {
              // Increase reduction for cut nodes (~10 Elo)
              if (cutNode)
                  r += 2;

              // Decrease reduction for moves that escape a capture. Filter out
              // castling moves, because they are coded as "king captures rook" and
              // hence break make_move(). (~2 Elo)
              else if (    type_of(move) == NORMAL
                       && !pos.see_ge(reverse_move(move)))
                  r -= 2 - (type_of(movedPiece) == PAWN);

              ss->statScore =  thisThread->mainHistory[us][from_to(move)]
                             + (*contHist[0])[movedPiece][to_sq(move)]
                             + (*contHist[1])[movedPiece][to_sq(move)]
                             + (*contHist[3])[movedPiece][to_sq(move)]
                             - 4826;

              // Decrease/increase reduction by comparing opponent's stat score (~10 Elo)
              if (ss->statScore >= -100 && (ss-1)->statScore < -112)
                  r--;

              else if ((ss-1)->statScore >= -125 && ss->statScore < -138)
                  r++;

              // Decrease/increase reduction for moves with a good/bad history (~30 Elo)
              r -= ss->statScore / 14615;
          }
          else
          {
            // Increase reduction for captures/promotions if late move and at low depth
            if (depth < 8 && moveCount > 2)
                r++;

            // Unless giving check, this capture is likely bad
            if (   !givesCheck
                && ss->staticEval + PieceValue[EG][pos.captured_piece()] + 211 * depth <= alpha)
                r++;
          }

          Depth d = std::clamp(newDepth - r, 1, newDepth);

          value = -search<NonPV>(pos, ss+1, -(alpha+1), -alpha, d, true);

          doFullDepthSearch = value > alpha && d != newDepth;

          didLMR = true;
      }
      else
      {
          doFullDepthSearch = !PvNode || moveCount > 1;

          didLMR = false;
      }

      // Step 17. Full depth search when LMR is skipped or fails high
      if (doFullDepthSearch)
      {
          value = -search<NonPV>(pos, ss+1, -(alpha+1), -alpha, newDepth, !cutNode);

          if (didLMR && !captureOrPromotion)
          {
              int bonus = value > alpha ?  stat_bonus(newDepth)
                                        : -stat_bonus(newDepth);

              if (move == ss->killers[0])
                  bonus += bonus / 4;

              update_continuation_histories(ss, movedPiece, to_sq(move), bonus);
          }
      }

      // For PV nodes only, do a full PV search on the first move or after a fail
      // high (in the latter case search only if value < beta), otherwise let the
      // parent node fail low with value <= alpha and try another move.
      if (PvNode && (moveCount == 1 || (value > alpha && (rootNode || value < beta))))
      {
          (ss+1)->pv = &thisThread->lines[ss->ply+1];

          value = -search<PV>(pos, ss+1, -beta, -alpha, newDepth, false);
      }

      // Step 18. Undo move
      pos.undo_move(move);

      if (somethingBAD)
      {
          std::cout << "<something bAD happened>" << pos
              << "<move: " << UCI::move(move) << ">" << std::endl;
      }

      assert(value > -VALUE_INFINITE && value < VALUE_INFINITE);

      // Step 19. Check for a new best move
      // Finished searching the move. If a stop occurred, the return value of
      // the search cannot be trusted, and we return immediately without
      // updating best move, PV and TT.
      if (Threads.stop.load(std::memory_order_relaxed))
      {
          return VALUE_ZERO;
      }

      if (rootNode)
      {
          RootMove& rm = *std::find(thisThread->rootMoves.begin(),
                                    thisThread->rootMoves.end(), move);

          // PV move or new best move?
          if (moveCount == 1 || value > alpha)
          {
              rm.score = value;
              rm.selDepth = thisThread->selDepth;
              prepend(rm.pv, move, (ss+1)->pv);

              // We record how often the best move has been changed in each
              // iteration. This information is used for time management: when
              // the best move changes frequently, we allocate some more time.
              if (moveCount > 1)
                  ++thisThread->bestMoveChanges;
          }
          else
              // All other moves but the PV are set to the lowest value: this
              // is not a problem when sorting because the sort is stable and the
              // move position in the list is preserved - just the PV is pushed up.
              rm.score = -VALUE_INFINITE;
      }

      if (value > bestValue)
      {
          bestValue = value;

          if (value > alpha)
          {
              bestMove = move;

              if (PvNode && !rootNode) // Update pv even in fail-high case
                  prepend(*ss->pv, move, (ss+1)->pv);

              if (PvNode && value < beta) // Update alpha! Always alpha < beta
                  alpha = value;
              else
              {
                  assert(value >= beta); // Fail high
                  ss->statScore = 0;

                  break;
              }
          }
      }

      if (move != bestMove)
      {
          if (captureOrPromotion && captureCount < 32)
              capturesSearched[captureCount++] = move;

          else if (!captureOrPromotion && quietCount < 64)
              quietsSearched[quietCount++] = move;
      }
    }

    // Step 20. Check for mate and stalemate
    // All legal moves have been searched and if there are no legal moves, it
    // must be a mate or a stalemate. If we are in a singular extension search then
    // return a fail low score.

    //assert(moveCount || !ss->inCheck || excludedMove || !MoveList<LEGAL>(pos).size());

    if (!moveCount)
    {
        if (excludedMove)
            bestValue = alpha;
        else
            bestValue = pos.is_mate_if_no_moves() ? mated_in(ss->ply) : VALUE_DRAW;
    }

    else if (bestMove)
        update_all_stats(pos, ss, bestMove, bestValue, beta, prevSq,
                         quietsSearched, quietCount, capturesSearched, captureCount, depth);

    // Bonus for prior countermove that caused the fail low
    else if (   (depth >= 3 || PvNode)
             && !priorCapture)
        update_continuation_histories(ss-1, pos.piece_on(prevSq), prevSq, stat_bonus(depth));

    if constexpr (PvNode)
        bestValue = std::min(bestValue, maxValue);

    assert(bestValue > -VALUE_INFINITE && bestValue < VALUE_INFINITE);

    return bestValue;
  }




  // update_all_stats() updates stats at the end of search() when a bestMove is found

  void update_all_stats(const Position& pos, Stack* ss, Move bestMove, Value bestValue, Value beta, Square prevSq,
                        Move* quietsSearched, int quietCount, Move* capturesSearched, int captureCount, Depth depth) {

    int bonus1, bonus2;
    Color us = pos.side_to_move();
    Thread* thisThread = pos.this_thread();
    CapturePieceToHistory& captureHistory = thisThread->captureHistory;
    Piece moved_piece = pos.moved_piece(bestMove);
    PieceType captured = type_of(pos.piece_on(to_sq(bestMove)));

    bonus1 = stat_bonus(depth + 1);
    bonus2 = bestValue > beta + PawnValueMg ? bonus1               // larger bonus
                                            : stat_bonus(depth);   // smaller bonus

    if (!pos.capture_or_promotion(bestMove))
    {
        update_quiet_stats(pos, ss, bestMove, bonus2, depth);

        // Decrease all the non-best quiet moves
        for (int i = 0; i < quietCount; ++i)
        {
            thisThread->mainHistory[us][from_to(quietsSearched[i])] << -bonus2;
            update_continuation_histories(ss, pos.moved_piece(quietsSearched[i]), to_sq(quietsSearched[i]), -bonus2);
        }
    }
    else
        captureHistory[moved_piece][to_sq(bestMove)][captured] << bonus1;

    // Extra penalty for a quiet TT or main killer move in previous ply when it gets refuted
    if (   ((ss-1)->moveCount == 1 || ((ss-1)->currentMove == (ss-1)->killers[0]))
        && !pos.captured_piece())
            update_continuation_histories(ss-1, pos.piece_on(prevSq), prevSq, -bonus1);

    // Decrease all the non-best capture moves
    for (int i = 0; i < captureCount; ++i)
    {
        moved_piece = pos.moved_piece(capturesSearched[i]);
        captured = type_of(pos.piece_on(to_sq(capturesSearched[i])));
        captureHistory[moved_piece][to_sq(capturesSearched[i])][captured] << -bonus1;
    }
  }


  // update_continuation_histories() updates histories of the move pairs formed
  // by moves at ply -1, -2, -4, and -6 with current move.

  void update_continuation_histories(Stack* ss, Piece pc, Square to, int bonus) {

    for (int i : {1, 2, 4, 6})
    {
        if (ss->inCheck && i > 2)
            break;
        if (is_ok((ss-i)->currentMove))
            (*(ss-i)->continuationHistory)[pc][to] << bonus;
    }
  }


  // update_quiet_stats() updates move sorting heuristics

  void update_quiet_stats(const Position& pos, Stack* ss, Move move, int bonus, int depth) {

    if (ss->killers[0] != move)
    {
        ss->killers[1] = ss->killers[0];
        ss->killers[0] = move;
    }

    Color us = pos.side_to_move();
    Thread* thisThread = pos.this_thread();
    thisThread->mainHistory[us][from_to(move)] << bonus;
    update_continuation_histories(ss, pos.moved_piece(move), to_sq(move), bonus);

    if (type_of(pos.moved_piece(move)) != PAWN)
        thisThread->mainHistory[us][from_to(reverse_move(move))] << -bonus;

    if (is_ok((ss-1)->currentMove))
    {
        Square prevSq = to_sq((ss-1)->currentMove);
        thisThread->counterMoves[pos.piece_on(prevSq)][prevSq] = move;
    }

    if (depth > 11 && ss->ply < MAX_LPH)
        thisThread->lowPlyHistory[ss->ply][from_to(move)] << stat_bonus(depth - 6);
  }

} // namespace


/// MainThread::check_time() is used to print debug info and, more importantly,
/// to detect when we are out of available time and thus stop the search.

void MainThread::check_time() {

  if (--callsCnt > 0)
      return;

  // When using nodes, ensure checking rate is not lower than 0.1% of nodes
  callsCnt = Limits.nodes ? std::min(1024, int(Limits.nodes / 1024)) : 1024;

  static TimePoint lastInfoTime = now();

  TimePoint elapsed = Time.elapsed();
  TimePoint tick = Limits.startTime + elapsed;

  if (tick - lastInfoTime >= 1000)
  {
      lastInfoTime = tick;
      dbg_print();
  }

  // We should not stop pondering until told so by the GUI
  if (ponder)
      return;

  // An explicit depth or move time disables adaptive timing, but not the clock limit.
  const bool clockLimited = !Limits.infinite && Limits.time[rootPos.side_to_move()] > 0;
  if (   ((Limits.use_time_management() || clockLimited) && elapsed > Time.maximum() - 10)
      || stopOnPonderhit
      || (Limits.movetime && elapsed >= Limits.movetime)
      || (Limits.nodes && Threads.nodes_searched() >= (uint64_t)Limits.nodes))
      Threads.stop = true;
}


/// UCI::pv() formats PV information according to the UCI protocol. UCI requires
/// that all (if any) unsearched PV lines are sent using a previous search score.

string UCI::pv(const Position& pos, Depth depth, Value alpha, Value beta) {

  std::stringstream ss;
  TimePoint elapsed = Time.elapsed() + 1;
  const RootMoves& rootMoves = pos.this_thread()->rootMoves;
  size_t pvIdx = pos.this_thread()->pvIdx;
  size_t multiPV = std::min((size_t)Options["MultiPV"].as_int(), rootMoves.size());
  uint64_t nodesSearched = Threads.nodes_searched();
  uint64_t tbHits = Threads.tb_hits() + rootMoves.size();

  for (size_t i = 0; i < multiPV; ++i)
  {
      bool updated = rootMoves[i].score != -VALUE_INFINITE;

      if (depth == 1 && !updated)
          continue;

      Depth d = updated ? depth : depth - 1;
      Value v = updated ? rootMoves[i].score : rootMoves[i].previousScore;

      if (ss.rdbuf()->in_avail()) // Not at first line
          ss << "\n";

      ss << "info"
         << " depth "    << d
         << " seldepth " << rootMoves[i].selDepth
         << " multipv "  << i + 1
         << " score "    << UCI::value(v);

      if (i == pvIdx)
          ss << (v >= beta ? " lowerbound" : v <= alpha ? " upperbound" : "");

      ss << " nodes "    << nodesSearched
         << " nps "      << nodesSearched * 1000 / elapsed;

      ss << " tbhits "   << tbHits
         << " time "     << elapsed
         << " pv";

      for (auto m : rootMoves[i].pv)
          ss << " " << Rules::notation(m);
  }

  return ss.str();
}

