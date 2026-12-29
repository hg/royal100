// SPDX-License-Identifier: GPL-3.0-or-later
//! Royal Chess 100. The rules protocol and search use the same position and action types.
//!
//! ```
//! let mut engine = royal100::Engine::new().unwrap();
//! engine.command("isready", 0, |s| assert_eq!(s, "readyok"));
//! ```
mod board;
mod endgame;
mod eval;
mod geometry;
mod psqt;
mod rules;
mod search;
mod uci;
pub use uci::{Engine, MAX_THREADS};
#[cfg(target_arch = "wasm32")]
mod wasm;
pub use rules::Codec;

pub const BUILD_ID: &str = match option_env!("BUILD_ID") {
    Some(id) => id,
    None => "local",
};
