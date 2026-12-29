#include <atomic>
#include <bit>
#include <condition_variable>
#include <cstdint>
#include <emscripten.h>
#include <mutex>
#include <thread>

using Row = unsigned __int128;

// Rule 30 on a ring of 128 cells. Count live cells over all generations.
uint64_t evolve(Row row, unsigned steps) {
    uint64_t total = 0;
    for (unsigned i = 0; i < steps; ++i) {
        Row left = (row << 1) | (row >> 127);
        Row right = (row >> 1) | (row << 127);
        row = left ^ (row | right);
        total += std::popcount(uint64_t(row)) + std::popcount(uint64_t(row >> 64));
    }
    return total;
}

static std::atomic<uint64_t> sum;
static unsigned threads, seed, steps;

// Match the engine's condition-variable wakeups. Emscripten's std::barrier
// polls with backoff, which adds idle-time-dependent delays between samples.
void rendezvous() {
    static std::mutex mutex;
    static std::condition_variable cv;
    static unsigned waiting = 0, phase = 0;
    std::unique_lock lock(mutex);
    const unsigned current = phase;
    if (++waiting == threads) {
        waiting = 0;
        ++phase;
        cv.notify_all();
    } else {
        cv.wait(lock, [current] { return phase != current; });
    }
}

void work(unsigned id) {
    rendezvous();
    uint64_t local = 0;
    for (unsigned job = id; job < 128; job += threads)
        local += evolve(seed + job, steps);
    sum.fetch_add(local, std::memory_order_relaxed);
    rendezvous();
}

extern "C" EMSCRIPTEN_KEEPALIVE void setup(unsigned count) {
    threads = count;
    for (unsigned id = 1; id < count; ++id)
        std::thread([id] { for (;;) work(id); }).detach();
}

extern "C" EMSCRIPTEN_KEEPALIVE double sample(unsigned first, unsigned generations) {
    seed = first;
    steps = generations;
    sum = 0;
    work(0);
    return double(sum.load());
}
