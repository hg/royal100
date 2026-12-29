use std::sync::atomic::{AtomicU32, AtomicU64, Ordering::Relaxed};
use std::sync::{Barrier, OnceLock};

// Rule 30 on a ring of 128 cells. Count live cells over all generations.
fn evolve(mut row: u128, steps: u32) -> u64 {
    let mut total = 0;
    for _ in 0..steps {
        row = row.rotate_left(1) ^ (row | row.rotate_right(1));
        total += u64::from(row.count_ones());
    }
    total
}

static SUM: AtomicU64 = AtomicU64::new(0);
static SEED: AtomicU32 = AtomicU32::new(0);
static STEPS: AtomicU32 = AtomicU32::new(0);
static POOL: OnceLock<(Barrier, u32)> = OnceLock::new();

fn work(id: u32) {
    let (gate, threads) = POOL.get().unwrap();
    gate.wait();
    let (seed, steps) = (SEED.load(Relaxed), STEPS.load(Relaxed));
    let mut local = 0;
    for job in (id..128).step_by(*threads as usize) {
        local += evolve(u128::from(seed + job), steps);
    }
    SUM.fetch_add(local, Relaxed);
    gate.wait();
}

#[unsafe(no_mangle)]
pub extern "C" fn setup(count: u32) {
    POOL.set((Barrier::new(count as usize), count)).unwrap();
    for id in 1..count {
        std::thread::spawn(move || {
            loop {
                work(id);
            }
        });
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn sample(first: u32, generations: u32) -> f64 {
    SEED.store(first, Relaxed);
    STEPS.store(generations, Relaxed);
    SUM.store(0, Relaxed);
    work(0);
    SUM.load(Relaxed) as f64
}
