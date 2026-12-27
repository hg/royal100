#include <cassert>

#include <algorithm> // For std::count
#include <map>
#include <memory> // For std::construct_at, std::destroy_at
#include "movegen.h"
#include "search.h"
#include "thread.h"

ThreadPool Threads; // Global object


/// Thread constructor launches the thread and waits until it goes to sleep
/// in idle_loop(). Note that 'searching' and 'exit' should be already set.

Thread::Thread(size_t n) : idx(n) {

  // Start only after all members are initialized. In WASM, idle_loop() can
  // publish threadStarted immediately on a preloaded pthread.
  stdThread = std::thread(&Thread::idle_loop, this);

#ifndef ROYAL_WASM
  // https://github.com/niklasf/stockfish.wasm/blob/8ae1790bdb509791dcbadd1c0d23e5448cf9b204/src/thread.cpp#L40
  wait_for_search_finished();
#endif
}


/// Thread destructor wakes up the thread in idle_loop() and waits
/// for its termination. Thread should be already waiting.

Thread::~Thread() {

  assert(!searching);

  exit = true;
  start_searching();
  stdThread.join();
}


/// Thread::bestMoveCount(Move move) return best move counter for the given root move

int Thread::best_move_count(Move move) const {

  auto rm = std::find(rootMoves.begin() + pvIdx,
                      rootMoves.begin() + pvLast, move);

  return rm != rootMoves.begin() + pvLast ? rm->bestMoveCount : 0;
}


/// Thread::clear() reset histories, usually before a new game

void Thread::clear() {

  counterMoves.fill(MOVE_NONE);
  mainHistory.fill(0);
  lowPlyHistory.fill(0);
  captureHistory.fill(0);
}


/// Thread::start_searching() wakes up the thread that will start the search

void Thread::start_searching() {

  std::lock_guard<std::mutex> lk(mutex);
  searching = true;
  cv.notify_one(); // Wake up the thread in idle_loop()
}


/// Thread::wait_for_search_finished() blocks on the condition variable
/// until the thread has finished searching.

void Thread::wait_for_search_finished() {

  std::unique_lock<std::mutex> lk(mutex);
  cv.wait(lk, [&]{ return !searching; });
}


/// Thread::idle_loop() is where the thread is parked, blocked on the
/// condition variable, when it has no work to do.

void Thread::idle_loop() {

  while (true)
  {
      std::unique_lock<std::mutex> lk(mutex);
      searching = false;

#ifdef ROYAL_WASM
      threadStarted = true;
#endif

      cv.notify_one(); // Wake up anyone waiting for search finished
      cv.wait(lk, [&]{ return searching; });

      if (exit)
          return;

      lk.unlock();

      search();
  }
}

/// ThreadPool::set() creates/destroys threads to match the requested number.
/// Created and launched threads will immediately go to sleep in idle_loop.
/// Upon resizing, threads are recreated to allow for binding if necessary.

void ThreadPool::set(size_t requested) {

  if (size() > 0) { // destroy any existing thread(s)
      main()->wait_for_search_finished();

      while (size() > 0)
          pop_back();
  }

  if (requested > 0) { // create new thread(s)
      if (!continuationHistory)
          continuationHistory = std::make_unique<ContinuationHistories>();

      push_back(std::make_unique<MainThread>(0));

      while (size() < requested)
          push_back(std::make_unique<Thread>(size()));
      clear();

      // Init thread number dependent search params.
      Search::init();
  }
  else
      continuationHistory.reset();
}


/// ThreadPool::clear() sets threadPool data to initial values

void ThreadPool::clear() {

  for (const auto& th : *this)
      th->clear();

  // The search threads are idle. Initialize the table in place without atomic stores.
  std::destroy_at(continuationHistory.get());
  std::construct_at(continuationHistory.get());
  for (auto& byCapture : *continuationHistory)
      for (auto& history : byCapture)
          history[NO_PIECE][0].fill(Search::CounterMovePruneThreshold - 1);

  main()->callsCnt = 0;
  main()->bestPreviousScore = VALUE_INFINITE;
  main()->previousTimeReduction = 1.0;
}


/// ThreadPool::start_thinking() wakes up main thread waiting in idle_loop() and
/// returns immediately. Main thread will wake up other threads and start the search.

void ThreadPool::start_thinking(Position& pos, StateListPtr& states,
                                const Search::LimitsType& limits, bool ponderMode) {

  main()->wait_for_search_finished();

  main()->stopOnPonderhit = stop = false;
  increaseDepth = true;
  main()->ponder = ponderMode;
  Search::Limits = limits;
  Search::RootMoves rootMoves;

  for (const auto& m : Rules::inspect(pos).legal)
      if (   limits.searchmoves.empty()
          || std::count(limits.searchmoves.begin(), limits.searchmoves.end(), m))
          rootMoves.emplace_back(m);

  // After ownership transfer 'states' becomes empty, so if we stop the search
  // and call 'go' again without setting a new position states.get() == NULL.
  assert(states.get() || setupStates.get());

  if (states.get())
      setupStates = std::move(states); // Ownership transfer, states is now empty

  // Earlier states stay alive in setupStates. Each thread owns its mutable root.
  for (const auto& th : *this)
  {
      th->nodes = th->tbHits = th->nmpMinPly = th->bestMoveChanges = 0;
      th->rootDepth = th->completedDepth = 0;
      th->rootMoves = rootMoves;
      th->rootPos.copy_root(pos, th->rootState, th.get());
  }

  main()->start_searching();
}

Thread* ThreadPool::get_best_thread() const {

    Thread* bestThread = front().get();
    std::map<Rules::Action, int64_t> votes;
    Value minScore = VALUE_NONE;

    // Find minimum score of all threads
    for (const auto& th: *this)
        minScore = std::min(minScore, th->rootMoves[0].score);

    // Vote according to score and depth, and select the best thread
    for (const auto& th : *this)
    {
        votes[th->rootMoves[0].pv[0]] +=
            (th->rootMoves[0].score - minScore + 14) * int(th->completedDepth);

          if (abs(bestThread->rootMoves[0].score) >= VALUE_TB_WIN_IN_MAX_PLY)
          {
              // Make sure we pick the shortest mate / TB conversion or stave off mate the longest
              if (th->rootMoves[0].score > bestThread->rootMoves[0].score)
                  bestThread = th.get();
          }
          else if (   th->rootMoves[0].score >= VALUE_TB_WIN_IN_MAX_PLY
                   || (   th->rootMoves[0].score > VALUE_TB_LOSS_IN_MAX_PLY
                       && votes[th->rootMoves[0].pv[0]] > votes[bestThread->rootMoves[0].pv[0]]))
              bestThread = th.get();
    }

    return bestThread;
}


/// Start non-main threads

void ThreadPool::start_searching() {

    for (const auto& th : *this)
        if (th.get() != front().get())
            th->start_searching();
}


/// Wait for non-main threads

void ThreadPool::wait_for_search_finished() const {

    for (const auto& th : *this)
        if (th.get() != front().get())
            th->wait_for_search_finished();
}
