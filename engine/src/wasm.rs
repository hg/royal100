//! Minimal UTF-8 ABI. The dispatcher owns the engine and command buffer.
//! Helpers share the search state but never call these exports.
use crate::Engine;
use std::cell::RefCell;

#[link(wasm_import_module = "royal")]
unsafe extern "C" {
    fn output(ptr: *const u8, len: usize);
    fn milliseconds() -> f64;
}
fn now() -> u64 {
    // SAFETY: the host monotonic clock has no memory arguments.
    unsafe { milliseconds() as u64 }
}
fn send(s: String) {
    // SAFETY: the host decodes the string synchronously before this call returns.
    unsafe { output(s.as_ptr(), s.len()) }
}
thread_local! {
    static ENGINE:RefCell<Option<Engine>>=const {RefCell::new(None)};
    static INPUT:RefCell<Vec<u8>>=const {RefCell::new(Vec::new())};
}
#[unsafe(no_mangle)]
pub extern "C" fn max_threads() -> usize {
    crate::MAX_THREADS
}
#[unsafe(no_mangle)]
pub extern "C" fn initialize(threads: usize) -> usize {
    let Some(mut engine) = Engine::new() else {
        return 0;
    };
    if !engine.resize(threads) {
        return 0;
    }
    let count = engine.threads();
    ENGINE.set(Some(engine));
    count
}
#[unsafe(no_mangle)]
pub extern "C" fn input(len: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn dispatch() -> bool {
    INPUT.with_borrow(|buf| {
        ENGINE.with_borrow_mut(|slot| {
            let e = slot.as_mut().unwrap();
            if !e.command(std::str::from_utf8(buf).unwrap_or_default(), now(), send) {
                slot.take();
                return false;
            }
            e.active()
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn tick() -> bool {
    ENGINE.with_borrow_mut(|slot| slot.as_mut().is_some_and(|e| e.tick(now, send)))
}
