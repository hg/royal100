//! An explicit PVS stack makes every iteration interruptible, including in a
//! browser with no shared memory. No host functions run inside `Search::step`.
use crate::{
    board::*,
    endgame::{MATE, Tables},
    eval::{Evaluator, Scores},
    geometry::*,
    rules::Game,
};
use std::sync::{
    Arc, OnceLock,
    atomic::{AtomicBool, AtomicI16, AtomicU64, Ordering::Relaxed},
};

const INF: i32 = 32001;
const MAX_PLY: usize = 246;
const MAX_ACTIONS: usize = MAX_PLY * 2 + 1;
#[cfg(test)]
mod tests;

pub type Line = Vec<Action>;
fn prepend(line: &mut Line, a: Action, tail: &[Action]) {
    line.clear();
    line.push(a);
    if tail.len() < MAX_ACTIONS {
        line.extend_from_slice(tail)
    }
}
#[test]
fn pv_boundary() {
    let (mut a, mut b) = (vec![], vec![]);
    for _ in 0..MAX_PLY {
        prepend(&mut b, Decline, &a);
        prepend(&mut a, Play(Move::new(Sq(0), Sq(10))), &b);
    }
    prepend(&mut b, Accept, &a);
    assert_eq!(b.len(), MAX_ACTIONS);
    assert_eq!(b.first(), Some(&Accept));
    assert_eq!(b.last(), Some(&Decline));
    prepend(&mut a, Accept, &b);
    assert_eq!(a, vec![Accept]);
}

const DESTINATIONS: usize = 1600;
const ROWS: usize = 4 * DESTINATIONS;
type ContinuationRow = [AtomicI16; DESTINATIONS];
const fn empty_continuation() -> ContinuationRow {
    [const { AtomicI16::new(0) }; DESTINATIONS]
}
static EMPTY_CONTINUATION: ContinuationRow = empty_continuation();
static MISSING_CONTINUATION: ContinuationRow = [const { AtomicI16::new(-1) }; DESTINATIONS];
// Concurrent WASI calloc/memory.fill can trap when another worker grows
// shared memory. Allocate before spawning and initialize used rows per go.
// Other targets can keep their smaller, lazy per-search allocation.
#[cfg(target_os = "wasi")]
pub struct Continuations(Vec<ContinuationRow>);
#[cfg(target_os = "wasi")]
impl Continuations {
    pub fn new() -> Option<Arc<Self>> {
        let mut rows = Vec::new();
        rows.try_reserve_exact(ROWS).ok()?;
        rows.resize_with(ROWS, empty_continuation);
        Some(Arc::new(Self(rows)))
    }
}

pub struct Shared {
    pub stop: AtomicBool,
    pub nodes: AtomicU64,
    pub limit: u64,
    history: Vec<AtomicI16>,
    #[cfg(target_os = "wasi")]
    continuations: Arc<Continuations>,
    #[cfg(target_os = "wasi")]
    initialized: Vec<OnceLock<()>>,
    #[cfg(not(target_os = "wasi"))]
    continuations: Vec<OnceLock<Box<ContinuationRow>>>,
    captures: Vec<AtomicI16>,
    reductions: [i32; 512],
}
impl Shared {
    pub fn new(
        limit: u64,
        threads: usize,
        #[cfg(target_os = "wasi")] continuations: Arc<Continuations>,
    ) -> Self {
        Self {
            stop: false.into(),
            nodes: 0.into(),
            limit,
            history: (0..63_000).map(|_| 0.into()).collect(),
            #[cfg(target_os = "wasi")]
            continuations,
            #[cfg(target_os = "wasi")]
            initialized: (0..ROWS).map(|_| OnceLock::new()).collect(),
            #[cfg(not(target_os = "wasi"))]
            continuations: (0..ROWS).map(|_| OnceLock::new()).collect(),
            captures: (0..DESTINATIONS * 9).map(|_| 0.into()).collect(),
            reductions: std::array::from_fn(|i| {
                ((24.8 + (threads as f64).ln()) * (i.max(1) as f64).ln()) as i32
            }),
        }
    }
    fn history(&self, c: Colour, m: Move) -> &AtomicI16 {
        self.history_row(c as usize, m)
    }
    fn near_root(&self, ply: usize, m: Move) -> &AtomicI16 {
        self.history_row(2 + ply, m)
    }
    // Preserve the fork's history collisions: a packed move uses seven
    // destination bits, but the colour and low-ply rows start 10000 apart.
    // One padded allocation keeps every index in bounds, including j10.
    fn history_row(&self, row: usize, m: Move) -> &AtomicI16 {
        &self.history[row * 10_000 + m.from.i() * 128 + m.to.i()]
    }
    fn continuation_row(&self, prev: usize) -> Option<&ContinuationRow> {
        #[cfg(not(target_os = "wasi"))]
        return self.continuations[prev].get().map(Box::as_ref);
        #[cfg(target_os = "wasi")]
        self.initialized[prev]
            .get()
            .map(|_| &self.continuations.0[prev])
    }
    fn continuation_row_or_default(&self, prev: usize) -> &ContinuationRow {
        if prev == usize::MAX {
            &MISSING_CONTINUATION
        } else {
            self.continuation_row(prev).unwrap_or(&EMPTY_CONTINUATION)
        }
    }
    fn continuation(&self, prev: usize, next: usize) -> i32 {
        if prev == usize::MAX {
            -1
        } else {
            self.continuation_row(prev)
                .map_or(0, |row| row[next].load(Relaxed) as i32)
        }
    }
    fn reward(&self, prev: usize, next: usize, delta: i32) {
        if prev == usize::MAX {
            return;
        }
        #[cfg(not(target_os = "wasi"))]
        let row = self.continuations[prev].get_or_init(|| Box::new(empty_continuation()));
        #[cfg(target_os = "wasi")]
        let row = {
            let row = &self.continuations.0[prev];
            self.initialized[prev].get_or_init(|| {
                for entry in row {
                    entry.store(0, Relaxed);
                }
            });
            row
        };
        update(&row[next], delta, 29952);
    }
    fn reduce(&self, improving: bool, depth: i32, count: usize) -> i32 {
        let r = self.reductions[depth.clamp(0, 511) as usize] * self.reductions[count.min(511)];
        (r + 570) / 1024 + i32::from(!improving && r > 1018)
    }
}
fn update(value: &AtomicI16, delta: i32, scale: i32) {
    let h = value.load(Relaxed) as i32;
    value.store((h + delta - h * delta.abs() / scale) as i16, Relaxed);
}
fn bonus(d: i32) -> i32 {
    if d > 15 {
        27
    } else {
        17 * d * d + 133 * d - 134
    }
}
fn destination(p: &Position, m: Move) -> usize {
    (p.turn as usize * 8 + p.at(m.from) as usize - 1) * 100 + m.to.i()
}

fn order_quiets(quiet: &mut [(i32, Action)], limit: i32) {
    // The first move seeds the sorted prefix regardless of score.
    let mut sorted = 1;
    for base in (1..quiet.len()).step_by(64) {
        // Collect the comparisons before swapping. Each swap touches
        // only the selected move and an earlier slot, so later bits
        // remain valid and the tail keeps its original partition order.
        let mut mask = 0u64;
        for (i, &(score, _)) in quiet[base..].iter().take(64).enumerate() {
            mask |= u64::from(score <= limit) << i;
        }
        while mask != 0 {
            quiet.swap(sorted, base + mask.trailing_zeros() as usize);
            sorted += 1;
            mask &= mask - 1;
        }
    }
    quiet[..sorted].sort_by_key(|entry| entry.0);
}

#[derive(Clone)]
pub struct Job {
    pub game: Game,
    pub roots: Vec<Action>,
    pub tables: Tables,
    pub scores: Scores,
    pub shared: Arc<Shared>,
    pub depth: i32,
    pub multi: usize,
    pub mate: i32,
}
impl Job {
    fn allows_table_probes(&self) -> bool {
        self.game.pos.all().count_ones() <= 5
    }
}
#[derive(Clone, Default)]
pub struct Answer {
    pub depth: i32,
    pub score: i32,
    pub line: Line,
}
impl Answer {
    pub fn info(&self, multi: usize, nodes: u64, ms: u64) -> String {
        let v = self.score;
        let value = if v.abs() >= MATE - MAX_PLY as i32 {
            format!(
                "mate {}",
                if v > 0 {
                    (MATE - v + 1) / 2
                } else {
                    (-MATE - v) / 2
                }
            )
        } else {
            format!("cp {}", v * 100 / 206)
        };
        let depth = self.depth;
        if self.line.is_empty() {
            return format!("info depth {depth} score {value}");
        }
        let pv = self
            .line
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join(" ");
        format!(
            "info depth {depth} seldepth {} multipv {multi} score {value} nodes {nodes} nps {} time {ms} pv {pv}",
            self.line.len().max(depth as usize),
            nodes * 1000 / ms.max(1)
        )
    }
    pub fn best(&self) -> String {
        let Some(a) = self.line.first() else {
            return "bestmove (none)".into();
        };
        let choice = !matches!(a, Play(_));
        let mut result = format!("{} {a}", if choice { "bestchoice" } else { "bestmove" });
        if let Some(Play(m)) = self.line.get(1) {
            result.push_str(&format!(
                "{}{}",
                if choice { " reply " } else { " ponder " },
                Play(*m)
            ))
        }
        result
    }
}
#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Enter,
    Pick,
    Reduced,
    Scout,
    Full,
    Done,
}
#[derive(Clone, Copy)]
enum NextMoves {
    Refutations(KingThreats),
    ScoreQuiets(Option<KingThreats>),
    Quiet(usize),
    Done,
}
struct Frame {
    p: Position,
    key: u64,
    checkers: Option<Bits>,
    ply: usize,
    depth: i32,
    alpha: i32,
    beta: i32,
    best: i32,
    eval: i32,
    search_evasions: bool,
    improving: bool,
    moves: Vec<Action>,
    order: Vec<(i32, Action)>,
    quiet: Vec<(i32, Action)>,
    rejected: Vec<Action>,
    next_moves: NextMoves,
    searched: Vec<Move>,
    index: usize,
    pv: Line,
    phase: Phase,
    child_depth: i32,
    cut: bool,
    previous: Kind,
    contexts: [usize; 4],
    context: usize,
    stat: i32,
    prev_stat: i32,
    prev_count: usize,
    initial_alpha: i32,
    refutations: [Option<Move>; 3],
    root_winners: Vec<Action>,
    reduced: bool,
    skip_quiets: bool,
}
impl Frame {
    fn new(p: Position) -> Self {
        Self {
            p,
            key: 0,
            checkers: None,
            ply: 0,
            depth: 0,
            alpha: 0,
            beta: 0,
            best: -INF,
            eval: 0,
            search_evasions: false,
            improving: false,
            moves: Vec::with_capacity(96),
            order: vec![],
            quiet: vec![],
            rejected: vec![],
            next_moves: NextMoves::Done,
            searched: vec![],
            index: 0,
            pv: vec![],
            phase: Phase::Enter,
            child_depth: 0,
            cut: false,
            previous: Empty,
            contexts: [usize::MAX; 4],
            context: usize::MAX,
            stat: 0,
            prev_stat: 0,
            prev_count: 0,
            initial_alpha: 0,
            refutations: [None; 3],
            root_winners: vec![],
            reduced: false,
            skip_quiets: false,
        }
    }
    fn reset(&mut self, depth: i32, alpha: i32, beta: i32, cut: bool) {
        self.depth = depth;
        self.alpha = alpha;
        self.initial_alpha = alpha;
        self.searched.clear();
        self.beta = beta;
        self.best = -INF;
        self.index = 0;
        self.skip_quiets = false;
        self.next_moves = NextMoves::Done;
        self.phase = Phase::Enter;
        self.pv.clear();
        self.cut = cut;
    }
    fn finish(&mut self, value: i32) {
        self.best = value;
        self.phase = Phase::Done
    }
    fn played_occurrences<'a>(&'a self, job: &'a Job) -> impl Iterator<Item = &'a u64> {
        job.game
            .history
            .iter()
            .rev()
            .take((self.p.half as usize).saturating_sub(self.ply))
            .filter(move |&&key| key == self.key)
    }
    fn cycle_score(&self, ancestors: &[Frame], job: &Job, nodes: u64) -> Option<i32> {
        if self.p.half < 4 || self.ply < 4 {
            return None;
        }
        let reversible = &ancestors[ancestors.len().saturating_sub(self.p.half as usize)..];
        let start = reversible.iter().rposition(|f| f.key == self.key)?;
        let mut played = self.played_occurrences(job);
        if played.next().is_none() {
            return Some(2 * (nodes & 1) as i32 - 1);
        }
        // Let the search explore a position only visited once in play.
        // Cutting off that early can hide a tactical exit from the checks.
        played.next()?;
        // Quiet shuffles can hide a winning or losing continuation. But
        // another lap of perpetual checks makes no progress, and extending
        // each check lets the horizon mistake that lap for an advantage.
        let mut checked_every_turn = [true; 2];
        for f in &reversible[start..] {
            checked_every_turn[f.p.turn as usize] &= f.checkers.is_some_and(|c| c != 0);
        }
        match (
            checked_every_turn[self.p.turn as usize],
            checked_every_turn[!self.p.turn as usize],
        ) {
            // A sub-centipawn tie-break against giving the same checks.
            (true, false) => Some(2),
            (false, true) => Some(-2),
            (true, true) => Some(0),
            _ => None,
        }
    }
    fn enter(&mut self, ancestors: &[Frame], job: &Job, cache: &mut Evaluator, nodes: u64) {
        let p = &self.p;
        self.key = p.key();
        let checkers = *self.checkers.get_or_insert_with(|| p.checkers());
        let threats = p.king_threats(checkers);
        // A mandatory king capture, like a check evasion, rules out
        // standing pat and requires all replies, including underpromotions.
        // Both princes suppress formal check. At positive depth protect
        // quiet escapes from pruning without requiring the king to move.
        self.search_evasions = threats.requires_reply()
            || self.depth > 0 && p.of(Prince).count_ones() == 2 && p.checking(!p.turn) != 0;
        self.eval = 32002;
        self.improving = false;
        let root = ancestors.is_empty();
        self.prev_stat = ancestors.last().map_or(0, |f| f.stat);
        self.prev_count = ancestors.last().map_or(0, |f| f.index);
        if !root && !p.pending {
            match p.outcome(p.has_moves_with(threats), false) {
                Outcome::Live => {}
                Outcome::Mate => return self.finish(-MATE + self.ply as i32),
                _ => return self.finish(0),
            }
            if job.allows_table_probes()
                && p.all().count_ones() == 3
                && p.of(Pawn) == 0
                && self.ply <= MAX_PLY - 100
                && let Some(v) = job.tables.score(p, self.ply as i32)
            {
                return self.finish(v);
            }
            if let Some(score) = self.cycle_score(ancestors, job, nodes) {
                return self.finish(score);
            }
            if self.depth > 0 {
                self.alpha = self.alpha.max(-MATE + self.ply as i32);
                self.beta = self.beta.min(MATE - self.ply as i32 - 1);
                if self.alpha >= self.beta {
                    return self.finish(self.alpha);
                }
            }
        }
        if self.ply >= MAX_PLY || (self.depth == 0 && self.ply == 0 && !p.pending) {
            return self.finish(if self.search_evasions && self.ply != 0 {
                0
            } else {
                cache.evaluate(p, self.key, &job.scores)
            });
        }
        if !p.pending && !self.search_evasions {
            self.eval = cache.evaluate(p, self.key, &job.scores);
            if self.depth <= 0 {
                if self.eval >= self.beta {
                    return self.finish(self.eval);
                }
                self.best = self.eval;
                self.alpha = self.alpha.max(self.best);
            } else {
                self.eval -= self.prev_stat / 512;
                let previous = |distance| {
                    ancestors
                        .len()
                        .checked_sub(distance)
                        .map_or(0, |i| ancestors[i].eval)
                };
                let prior = if previous(2) == 32002 {
                    previous(4)
                } else {
                    previous(2)
                };
                self.improving = prior == 32002 || self.eval > prior;
                if self.beta == self.alpha + 1
                    && self.depth < 6
                    && self.eval - 227 * (self.depth - i32::from(self.improving)) >= self.beta
                    && self.eval < 10000
                {
                    return self.finish(self.eval);
                }
            }
        }
        self.rejected.clear();
        if !root {
            p.generate(
                &mut self.moves,
                threats,
                !self.search_evasions,
                Some(&mut self.rejected),
            );
        }
        self.phase = Phase::Pick;
        // A lone quiescence move needs neither ordering nor a second
        // list. The picker still applies its normal exchange test.
        if self.depth == 0 && self.moves.len() <= 1 {
            if !self.rejected.is_empty() {
                self.moves.clear();
            }
            return;
        }
        if !p.pending {
            let mut previous = ancestors.iter().rev().filter(|f| !f.p.pending);
            if self.depth > 0 {
                self.contexts = [
                    previous.next(),
                    previous.next(),
                    previous.nth(1),
                    previous.nth(1),
                ]
                .map(|frame| frame.map_or(usize::MAX, |f| f.context));
            } else if self.search_evasions {
                // Quiet evasions only use the immediately preceding move.
                self.contexts[0] = previous.next().map_or(usize::MAX, |f| f.context);
            }
            self.order.clear();
            self.quiet.clear();
            for &a in &self.moves {
                let Play(m) = a else { continue };
                let victim = p.captured(m);
                let priority = if self.search_evasions {
                    if victim != Empty {
                        -1_000_000 - victim.value() + p.at(m.from) as i32
                    } else {
                        let dest = destination(p, m);
                        -(job.shared.history(p.turn, m).load(Relaxed) as i32)
                            - job.shared.continuation(self.contexts[0], dest)
                    }
                } else if !root
                    || m.special == Promote(Queen)
                    || victim != Empty && !matches!(m.special, Promote(_))
                {
                    let dest = destination(p, m);
                    let target = if m.special == EnPassant {
                        Empty
                    } else {
                        victim
                    };
                    let value = target.value() * 6
                        + job.shared.captures[dest * 9 + target as usize].load(Relaxed) as i32;
                    -1_000_000 - value
                } else {
                    self.quiet.push((0, a));
                    continue;
                };
                self.order.push((priority, a));
            }
            let staged = !self.search_evasions && self.depth > 0;
            if staged {
                self.next_moves = NextMoves::Refutations(threats);
            }
            // Swapping the maximum forward also orders tied captures.
            for i in 0..self.order.len().saturating_sub(1) {
                let rest = &mut self.order[i..];
                let best = rest.iter().enumerate().min_by_key(|(_, x)| x.0).unwrap().0;
                rest.swap(0, best);
            }
            self.moves.clear();
            // Keep losing captures in order for the final stage.
            self.order.retain(|&(priority, a)| {
                if self.rejected.contains(&a) {
                    return false;
                }
                let Play(m) = a else { unreachable!() };
                if staged && !p.see(m, (priority + 1_000_000) * 69 / 1024) {
                    return true;
                }
                self.moves.push(a);
                false
            });
            // At a repeated root try ways out before playing another
            // lap. Keep the repeated moves in the final stage: one may
            // still be best, or the only move allowed by searchmoves.
            if root && staged && self.played_occurrences(job).next().is_some() {
                self.quiet.retain(|&entry| {
                    let mut child = *p;
                    child.play(entry.1);
                    if child.half != 0 && job.game.history.contains(&child.key()) {
                        self.order.push(entry);
                        false
                    } else {
                        true
                    }
                });
            }
        }
    }
    // Keep quiet generation and scoring out of the main search loop.
    // A capture or an ordinary refutation can cut off before either.
    #[inline(never)]
    fn generate_quiets(&mut self, threats: KingThreats) {
        self.p.quiets(threats, |a, legal| {
            if !legal {
                self.rejected.push(a);
            }
            self.quiet.push((0, a));
        });
    }
    #[inline(never)]
    fn add_refutations(&mut self, threats: KingThreats, root: bool) {
        // Root quiets come from the (possibly filtered) root list.
        let mut deferred = (!root).then_some(threats);
        self.rejected.clear();
        for m in self.refutations.into_iter().flatten() {
            // Keep the usual priority for single pushes and second-rank
            // doubles. Other pushes stay in the ordinary quiet list.
            let distance = m.from.rank().abs_diff(m.to.rank());
            if !root
                && self.p.at(m.from) == Pawn
                && distance > 1
                && (distance != 2 || self.p.turn.relative(m.from.rank()) != 1)
            {
                continue;
            }
            let a = Play(m);
            let candidate = match deferred.and_then(|t| self.p.quiet_candidate(t, m)) {
                Some(legal) => legal,
                None => {
                    if let Some(t) = deferred.take() {
                        self.generate_quiets(t);
                    }
                    self.quiet.iter().any(|x| x.1 == a)
                }
            };
            if !candidate || self.rejected.contains(&a) {
                continue;
            }
            self.moves.push(a);
            self.rejected.push(a);
        }
        self.next_moves = NextMoves::ScoreQuiets(deferred);
    }
    #[inline(never)]
    fn score_quiets(&mut self, shared: &Shared) {
        let p = &self.p;
        let quiet = self.quiet.as_mut_slice();
        if !self.skip_quiets && !quiet.is_empty() {
            // Resolve rows once, after the previous stage has updated history.
            let rows = self
                .contexts
                .map(|prev| shared.continuation_row_or_default(prev));
            for (score, action) in quiet.iter_mut() {
                let Play(m) = *action else { unreachable!() };
                let dest = destination(p, m);
                let [a, b, c, d] = rows.map(|row| row[dest].load(Relaxed) as i32);
                let low = if self.ply < 4 && self.depth >= 3 {
                    (self.depth / 3).min(4) * shared.near_root(self.ply, m).load(Relaxed) as i32
                } else {
                    0
                };
                *score =
                    -(shared.history(p.turn, m).load(Relaxed) as i32) - 2 * (a + b + c) - d - low;
            }
            order_quiets(quiet, 3000 * self.depth);
        }
    }
    fn next_move(&mut self, shared: &Shared, root: bool) -> Option<Action> {
        while self.index == self.moves.len() {
            match self.next_moves {
                NextMoves::Refutations(threats) => {
                    self.add_refutations(threats, root);
                }
                NextMoves::ScoreQuiets(deferred) => {
                    // Captures and refutations can update history.
                    if !self.skip_quiets
                        && let Some(threats) = deferred
                    {
                        self.generate_quiets(threats);
                    }
                    self.score_quiets(shared);
                    self.next_moves = NextMoves::Quiet(0);
                }
                NextMoves::Quiet(i) => {
                    // Only appended moves count toward later reductions.
                    if !self.skip_quiets
                        && let Some((offset, &(_, a))) = self.quiet[i..]
                            .iter()
                            .enumerate()
                            .find(|(_, x)| !self.rejected.contains(&x.1))
                    {
                        self.moves.push(a);
                        self.next_moves = NextMoves::Quiet(i + offset + 1);
                    } else {
                        self.moves.extend(self.order.iter().map(|x| x.1));
                        self.next_moves = NextMoves::Done;
                    }
                }
                NextMoves::Done => return None,
            }
        }
        let a = self.moves[self.index];
        self.index += 1;
        Some(a)
    }
    fn play_from(&mut self, p: &Position, a: Action) {
        self.p = *p;
        self.p.play(a);
        self.checkers = None;
    }
    fn pick(&mut self, child: &mut Frame, job: &Job, root: bool) {
        while let Some(a) = self.next_move(&job.shared, root) {
            let p = &self.p;
            let Play(m) = a else {
                child.play_from(p, a);
                child.ply = self.ply;
                child.previous = self.previous;
                child.reset(self.depth, self.alpha, self.beta, self.cut);
                self.phase = Phase::Full;
                return;
            };
            let victim = p.captured(m);
            let capture = victim != Empty || matches!(m.special, Promote(_));
            let count = self.index;
            let depth = self.depth;
            let pruning = !root
                && !self.search_evasions
                && p.non_pawn[p.turn as usize] != 0
                && self.best > -31508;
            let threshold = (3 + depth * depth) >> usize::from(!self.improving);
            let late = pruning && count as i32 >= threshold;
            self.skip_quiets = depth > 0 && late;
            // Against a prince, pruning never treats a move as giving
            // check. Defer copying and updating the board until it survives.
            let defer = p.get(!p.turn, Prince) != 0;
            let gives = if defer {
                false
            } else {
                child.play_from(p, a);
                let checks = child.p.checkers();
                child.checkers = Some(checks);
                checks != 0
            };
            let dest = destination(p, m);
            self.context =
                dest + DESTINATIONS * (capture as usize + 2 * self.search_evasions as usize);
            let reduction = job.shared.reduce(self.improving, depth, count);
            let lmr = (depth - 1 - reduction).max(0);
            if depth <= 0 {
                if !self.search_evasions && !gives && !p.see(m, -124) {
                    continue;
                }
            } else if pruning {
                if !capture && !gives {
                    let [a, b, c, d] = self
                        .contexts
                        .map(|prev| job.shared.continuation(prev, dest));
                    if lmr < 4 + i32::from(self.prev_stat > 0 || self.prev_count == 1)
                        && a < 0
                        && b < 0
                    {
                        continue;
                    }
                    if lmr < 6
                        && self.eval + 284 + 188 * lmr <= self.alpha
                        && a + b + c + d / 2 < 28388
                        || !p.see(m, -(29 - lmr.min(17)) * lmr * lmr)
                    {
                        continue;
                    }
                } else if !gives
                    && lmr < 1
                    && job.shared.captures[dest * 9 + p.at(m.to) as usize].load(Relaxed) < 0
                    || !gives
                        && lmr < 6
                        && !(self.beta > self.alpha + 1 && self.best.abs() < 2)
                        && self.eval + 267 + 391 * lmr + victim.value() <= self.alpha
                        && p.at(m.from).value() >= victim.value()
                    || !p.see(m, -202 * depth)
                {
                    continue;
                }
            }
            if defer {
                child.play_from(p, a);
            }
            child.ply = self.ply + 1;
            child.previous = victim;
            let extension = if depth <= 0 {
                0
            } else if p.half > 80 && (capture || p.at(m.from) == Pawn) {
                2
            } else {
                i32::from(
                    gives && (p.see(m, 0) || p.pins(!p.turn) & m.from.bit() != 0)
                        || m.special == Castle
                        || Some(m) == self.refutations[0]
                            && p.at(m.from) == Pawn
                            && p.turn.relative(m.to.rank()) > 4
                            && !squares(p.get(!p.turn, Pawn)).any(|s| {
                                s.file().abs_diff(m.to.file()) <= 1
                                    && p.turn.relative(s.rank()) > p.turn.relative(m.to.rank())
                            })
                        || self.previous.end_value() > 206
                            && p.non_pawn.iter().sum::<i32>() <= 2552,
                )
            };
            self.child_depth = (depth - 1 + extension).max(0);
            let mut d = self.child_depth;
            self.reduced = false;
            // In open bishop and rook endings a late move can shut down
            // a whole ray. Keep the reply and follow-up at depth three.
            let keep_depth = depth == 3
                && p.all().count_ones() <= 6
                && p.of(Prince) == 0
                && p.of(Rook) | p.of(Bishop) != 0;
            let lmr = depth >= 3
                && !keep_depth
                && count > if root { 3 } else { 1 }
                && (!root || !self.root_winners.contains(&a))
                && !(child.p.all().count_ones() <= 5
                    && child.p.of(Pawn) == 0
                    && child.p.king(White).dist(child.p.king(Black)) <= 2)
                && (!capture || late || self.eval + victim.end_value() <= self.alpha || self.cut);
            if lmr {
                let mut r = reduction + i32::from(late) - i32::from(self.prev_count > 13);
                if !capture {
                    if self.cut {
                        r += 2
                    } else if m.special == Normal && !child.p.see(Move::new(m.to, m.from), 0) {
                        r -= 2 - i32::from(p.at(m.from) == Pawn)
                    }
                    let [a, b, c, _] = self
                        .contexts
                        .map(|prev| job.shared.continuation(prev, dest));
                    self.stat =
                        job.shared.history(p.turn, m).load(Relaxed) as i32 + a + b + c - 4826;
                    if self.stat >= -100 && self.prev_stat < -112 {
                        r -= 1
                    } else if self.prev_stat >= -125 && self.stat < -138 {
                        r += 1
                    }
                    r -= self.stat / 14615;
                } else {
                    r += i32::from(depth < 8 && count > 2);
                    r += i32::from(
                        !gives && self.eval + victim.end_value() + 211 * depth <= self.alpha,
                    )
                }
                d = (d - r).clamp(1, d);
                self.reduced = d < self.child_depth;
            }
            if count == 1 || depth <= 0 {
                self.phase = Phase::Full;
                child.reset(
                    d,
                    -self.beta,
                    -self.alpha,
                    self.beta == self.alpha + 1 && !self.cut,
                )
            } else {
                self.phase = if d < self.child_depth {
                    Phase::Reduced
                } else {
                    Phase::Scout
                };
                child.reset(d, -self.alpha - 1, -self.alpha, lmr || !self.cut)
            }
            return;
        }
        self.phase = Phase::Done;
    }
    fn follow_up(&self) -> usize {
        if self.index > 0
            && let Play(Move {
                special: Promote(k),
                to,
                ..
            }) = self.moves[self.index - 1]
        {
            return (self.p.turn as usize * 8 + k as usize - 1) * 100 + to.i();
        }
        self.context % DESTINATIONS
    }
    fn accept(&mut self, child: &mut Frame, shared: &Shared) {
        let a = self.moves[self.index - 1];
        let score = if self.p.pending {
            child.best
        } else {
            -child.best
        };
        if self.phase == Phase::Scout
            && self.reduced
            && let Play(m) = a
            && self.p.captured(m) == Empty
        {
            let mut gain = bonus(self.child_depth) * if score > self.alpha { 1 } else { -1 };
            if Some(m) == self.refutations[0] {
                gain += gain / 4
            }
            for &prev in &self.contexts[..if self.search_evasions { 2 } else { 4 }] {
                shared.reward(prev, self.context % DESTINATIONS, gain)
            }
        }
        if score > self.alpha {
            if self.phase == Phase::Reduced {
                self.phase = Phase::Scout;
                child.reset(self.child_depth, -self.alpha - 1, -self.alpha, !self.cut);
                return;
            }
            if self.phase == Phase::Scout
                && self.beta > self.alpha + 1
                && (self.ply == 0 || score < self.beta)
            {
                self.phase = Phase::Full;
                child.reset(self.child_depth, -self.beta, -self.alpha, false);
                return;
            }
        }
        if score <= self.alpha
            && self.depth > 0
            && let Play(m) = a
        {
            self.searched.push(m)
        }
        if score > self.best {
            self.best = score;
            prepend(&mut self.pv, a, &child.pv);
            self.alpha = self.alpha.max(score);
        }
        if self.alpha >= self.beta {
            if self.depth > 0 {
                self.stat = 0;
            }
            self.phase = Phase::Done;
        } else {
            self.phase = Phase::Pick
        }
    }
    fn reward(&self, shared: &Shared, killers: &mut [Option<Move>; 2]) {
        if self.depth <= 0 || self.best <= self.initial_alpha {
            return;
        }
        let Some(&Play(best)) = self.pv.first() else {
            return;
        };
        let quiet = |m: Move| self.p.captured(m) == Empty && !matches!(m.special, Promote(_));
        let better = bonus(self.depth + 1);
        let gain = if self.best > self.beta + 124 {
            better
        } else {
            bonus(self.depth)
        };
        if quiet(best) {
            if self.depth > 11 && self.ply < 4 {
                update(
                    shared.near_root(self.ply, best),
                    bonus(self.depth - 6),
                    10692,
                );
            }
            if killers[0] != Some(best) {
                *killers = [Some(best), killers[0]]
            }
            if self.p.at(best.from) != Pawn {
                update(
                    shared.history(self.p.turn, Move::new(best.to, best.from)),
                    -gain,
                    10692,
                )
            }
        }
        for &m in self.searched.iter().chain(std::iter::once(&best)) {
            let key = destination(&self.p, m);
            if !quiet(m) {
                update(
                    &shared.captures[key * 9 + self.p.at(m.to) as usize],
                    if m == best { better } else { -better },
                    10692,
                );
            } else if quiet(best) {
                let delta = if m == best { gain } else { -gain };
                update(shared.history(self.p.turn, m), delta, 10692);
                for &prev in &self.contexts[..if self.search_evasions { 2 } else { 4 }] {
                    shared.reward(prev, key, delta)
                }
            }
        }
    }
}

#[test]
fn quiet_partition_preserves_ties_and_tail_across_mask_boundaries() {
    for len in [1, 2, 63, 64, 65, 66, 128, 129, 130, 193] {
        for limit in [-1, 2, 6] {
            let mut moves: Vec<_> = (0..len)
                .map(|i| {
                    let m = Move::new(Sq(i / 10), Sq(90 + i % 10));
                    ((i32::from(i) * 3 + 6) % 7, Play(m))
                })
                .collect();
            let mut expected = moves.clone();
            let mut sorted = 1;
            for i in 1..expected.len() {
                if expected[i].0 <= limit {
                    expected.swap(sorted, i);
                    sorted += 1;
                }
            }
            expected[..sorted].sort_by_key(|entry| entry.0);
            order_quiets(&mut moves, limit);
            assert_eq!(moves, expected, "len={len}, limit={limit}");
        }
    }
}

#[test]
fn quiet_stage_skips_duplicates_and_preserves_move_count() {
    let shared = Shared::new(
        0,
        1,
        #[cfg(target_os = "wasi")]
        Continuations::new().unwrap(),
    );
    let mut f = Frame::new(Position::parse("9k/55/55/55/55/55/55/2p7/PP8/9K w - - - 0 1").unwrap());
    let killer = Move::new(Sq(10), Sq(20));
    let long = Move::new(Sq(11), Sq(41));
    let deferred = Play(Move::new(Sq(11), Sq(22)));
    f.reset(3, -INF, INF, false);
    f.next_moves = NextMoves::Refutations(f.p.king_threats(f.p.checkers()));
    f.refutations = [Some(killer), Some(long), Some(killer)];
    f.order.push((0, deferred));
    assert_eq!(f.next_move(&shared, false), Some(Play(killer)));
    assert_eq!(
        f.next_move(&shared, false),
        Some(Play(Move::new(Sq(11), Sq(21))))
    );
    f.skip_quiets = true;
    assert_eq!(f.next_move(&shared, false), Some(deferred));
    assert_eq!(f.index, 3);
    assert_eq!(f.next_move(&shared, false), None);

    // With only ordinary refutations, even a duplicate killer should
    // leave the quiet list untouched until the next stage.
    f.reset(3, -INF, INF, false);
    f.moves.clear();
    f.quiet.clear();
    f.next_moves = NextMoves::Refutations(f.p.king_threats(f.p.checkers()));
    f.refutations = [Some(killer), Some(killer), None];
    assert_eq!(f.next_move(&shared, false), Some(Play(killer)));
    assert!(f.quiet.is_empty());
    assert_eq!(
        f.next_move(&shared, false),
        Some(Play(Move::new(Sq(11), Sq(21))))
    );
    assert!(!f.quiet.is_empty());
}

pub struct Search {
    job: Job,
    stack: Vec<Frame>,
    top: usize,
    killers: Vec<[Option<Move>; 2]>,
    roots: Vec<Action>,
    depth: i32,
    partial: Vec<Answer>,
    pub answers: Vec<Answer>,
    pub done: bool,
    nodes: u64,
    delta: i32,
    counters: Vec<Option<Move>>,
}
impl Search {
    pub fn new(job: Job, id: usize) -> Self {
        let mut roots = job.roots.clone();
        let offset = id % roots.len();
        roots.rotate_left(offset);
        let mut s = Self {
            stack: vec![Frame::new(job.game.pos)],
            top: 0,
            killers: vec![[None; 2]; MAX_PLY + 1],
            depth: job.depth.min(1),
            job,
            roots,
            partial: vec![],
            answers: vec![],
            done: false,
            nodes: 0,
            delta: 19,
            counters: vec![None; DESTINATIONS],
        };
        s.begin();
        s
    }
    fn begin(&mut self) {
        let root = &mut self.stack[0];
        self.delta = 19;
        let (alpha, beta) = if self.depth >= 4 {
            let prev = self.answers[self.partial.len()].score;
            ((prev - self.delta).max(-INF), (prev + self.delta).min(INF))
        } else {
            (-INF, INF)
        };
        root.reset(self.depth, alpha, beta, false);
        root.moves.clear();
        root.moves.extend(
            self.roots
                .iter()
                .copied()
                .filter(|m| !self.partial.iter().any(|v| v.line.first() == Some(m))),
        );
    }
    fn iteration(&mut self) -> bool {
        let root = &mut self.stack[0];
        if root.best <= root.initial_alpha || root.best >= root.beta {
            let mut alpha = root.initial_alpha;
            let mut beta = root.beta;
            let mut depth = self.depth;
            if root.best <= alpha {
                beta = (alpha + beta) / 2;
                alpha = (root.best - self.delta).max(-INF);
            } else {
                beta = (root.best + self.delta).min(INF);
                // Avoid compounding reductions outside table range and
                // in queen endings, where checks can hide the conversion.
                // Repeated roots keep the full horizon to see past the cycle.
                if root.played_occurrences(&self.job).next().is_none() {
                    if self.job.allows_table_probes() && root.p.of(Queen) == 0 {
                        depth = root.depth;
                    }
                    depth = (depth - 1).max(1);
                }
            }
            root.moves.clear();
            root.moves.extend(
                self.roots
                    .iter()
                    .copied()
                    .filter(|m| !self.partial.iter().any(|v| v.line.first() == Some(m))),
            );
            self.delta += self.delta / 4 + 5;
            root.reset(depth, alpha, beta, false);
            return false;
        }
        let mut line = root.pv.clone();
        if line.is_empty() {
            line.push(root.moves[0])
        }
        if !root.root_winners.contains(&line[0]) {
            root.root_winners.push(line[0])
        }
        self.partial.push(Answer {
            depth: self.depth,
            score: root.best,
            line,
        });
        if self.partial.len() < self.job.multi.min(self.roots.len()) {
            self.begin();
            return false;
        }
        self.answers.clear();
        std::mem::swap(&mut self.answers, &mut self.partial);
        self.answers.sort_by_key(|v| -v.score);
        self.done = self.depth >= self.job.depth
            || self.job.mate > 0 && self.answers[0].score >= MATE - 2 * self.job.mate;
        if !self.done {
            self.depth += 1;
            self.begin()
        }
        true
    }
    // Return after a bounded batch or a complete MultiPV iteration.
    pub fn step(&mut self, cache: &mut Evaluator) -> bool {
        let old = self.nodes;
        let shared = &self.job.shared;
        let count = shared
            .limit
            .saturating_sub(shared.nodes.load(Relaxed))
            .min(128);
        let mut completed = false;
        while self.nodes - old < count {
            let i = self.top;
            while self.stack.len() < i + 5 {
                self.stack.push(Frame::new(self.job.game.pos))
            }
            let (ancestors, tail) = self.stack.split_at_mut(i);
            let [frame, child, future @ ..] = tail else {
                unreachable!()
            };
            // Enter, pick and finish can run consecutively on the same
            // frame. Only descending to a child consumes the node budget.
            if frame.phase == Phase::Enter {
                if frame.depth > 0 {
                    if frame.ply + 2 <= MAX_PLY {
                        self.killers[frame.ply + 2] = [None; 2]
                    }
                    future[if i == 0 { 2 } else { 0 }].stat = 0;
                    let killers = self.killers[frame.ply];
                    let counter = ancestors
                        .last()
                        .and_then(|f| self.counters.get(f.follow_up()))
                        .copied()
                        .flatten();
                    frame.refutations = [killers[0], killers[1], counter];
                }
                frame.enter(ancestors, &self.job, cache, self.nodes)
            }
            if frame.phase == Phase::Pick {
                frame.pick(child, &self.job, i == 0);
                if frame.phase != Phase::Done {
                    self.nodes += u64::from(!frame.p.pending);
                    self.top += 1;
                    continue;
                }
            }
            debug_assert!(frame.phase == Phase::Done);
            frame.reward(shared, &mut self.killers[frame.ply]);
            let Some(parent) = ancestors.last_mut() else {
                completed = true;
                break;
            };
            if frame.depth > 0 && !parent.p.pending && !frame.p.pending {
                let ctx = parent.follow_up();
                let gain = if frame.best > frame.initial_alpha {
                    if let Some(&Play(best)) = frame.pv.first()
                        && frame.p.captured(best) == Empty
                        && !matches!(best.special, Promote(_))
                    {
                        self.counters[ctx] = Some(best)
                    }
                    if parent.index == 1
                        || parent.refutations[0].map(Play) == Some(parent.moves[parent.index - 1])
                    {
                        -bonus(frame.depth + 1)
                    } else {
                        0
                    }
                } else if frame.depth >= 3 || frame.beta > frame.initial_alpha + 1 {
                    bonus(frame.depth)
                } else {
                    0
                };
                if gain != 0
                    && frame.previous == Empty
                    && (!frame.pv.is_empty() || !frame.searched.is_empty())
                {
                    for &prev in &parent.contexts[..if parent.search_evasions { 2 } else { 4 }] {
                        shared.reward(prev, ctx, gain)
                    }
                }
            }
            // A re-search resets this frame in place. Otherwise resume
            // the parent with the result it just accepted.
            parent.accept(frame, shared);
            if frame.phase != Phase::Enter {
                self.top -= 1;
            }
        }
        if shared.nodes.fetch_add(self.nodes - old, Relaxed) + self.nodes - old >= shared.limit {
            shared.stop.store(true, Relaxed)
        }
        completed && self.iteration()
    }
}
