#include <iostream>

#ifdef ROYAL_WASM
#include <emscripten.h>
#endif

#include "bitboard.h"
#include "codec.h"
#include "position.h"
#include "search.h"
#include "thread.h"
#include "uci.h"

namespace PSQT {
  void init();
}

int main(int argc, char* argv[]) {

  UCI::init(Options);
  PSQT::init();
  Bitboards::init();
  Position::init();
  Threads.set(size_t(Options["Threads"].as_double()));
  Search::clear(); // After threads are up

#ifdef ROYAL_WASM
  // Keep the search thread alive for commands from JavaScript.
  emscripten_exit_with_live_runtime();
#else
  if (argc == 2 && std::string(argv[1]) == "--rules") Rules::worker();
  else UCI::loop(argc, argv);
  Threads.set(0);
#endif

  return 0;
}
