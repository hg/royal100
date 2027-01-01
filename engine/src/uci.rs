use crate::{
    board::*,
    endgame::{MATE, Store, Table},
    eval::{Evaluator, Scores},
    geometry::*,
    rules::{Codec, Game},
    search::*,
};
use std::sync::{Arc, atomic::Ordering::Relaxed, mpsc};
use std::thread;

pub const MAX_THREADS: usize = if cfg!(target_arch = "wasm32") {
    // MiB: shared tables, scratch and histories; per-search-thread budget;
    // allocator and resize headroom. See plan/rust-results.md.
    const SHARED: usize = 896;
    const PER_THREAD: usize = 24;
    const HEADROOM: usize = 768;
    (2048 - SHARED - HEADROOM) / PER_THREAD
} else {
    512
};

// Legacy output names the king's destination unless the same token
// would describe an ordinary king step in this position.
fn move_name(m: Move, legal: &[Action]) -> String {
    if m.special == Castle
        && legal.contains(&Play(Move::new(m.from, castle_squares(m.from, m.to).0)))
    {
        return Play(m).to_string();
    }
    m.legacy()
}

struct Helper {
    send: mpsc::Sender<Box<Job>>,
    result: mpsc::Receiver<Answer>,
    handle: Option<thread::JoinHandle<()>>,
}
impl Helper {
    fn spawn(id: usize) -> Result<Self, ()> {
        let mut cache = Evaluator::new()?;
        let (send, rx) = mpsc::channel::<Box<Job>>();
        let (tx, result) = mpsc::channel();
        let handle = thread::Builder::new()
            .stack_size(2 << 20)
            .spawn(move || {
                while let Ok(job) = rx.recv() {
                    let shared = job.shared.clone();
                    let mut s = Search::new(*job, id);
                    while !shared.stop.load(Relaxed) && !s.done {
                        s.step(&mut cache);
                    }
                    if tx
                        .send(s.answers.into_iter().next().unwrap_or_default())
                        .is_err()
                    {
                        break;
                    }
                }
            })
            .map_err(|_| ())?;
        Ok(Self {
            send,
            result,
            handle: Some(handle),
        })
    }
}
impl Drop for Helper {
    fn drop(&mut self) {
        drop(std::mem::replace(&mut self.send, mpsc::channel().0));
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}
struct Options {
    multi: usize,
    overhead: u64,
    slow: u64,
    ponder: bool,
    nodestime: u64,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            multi: 1,
            overhead: 10,
            slow: 100,
            ponder: false,
            nodestime: 0,
        }
    }
}
struct Limits {
    depth: i32,
    mate: i32,
    nodes: u64,
    time: u64,
    optimum: u64,
    movetime: bool,
    infinite: bool,
    ponder: bool,
    filtered: bool,
}
impl Limits {
    fn parse(
        args: &str,
        p: &Position,
        options: &Options,
        roots: &mut Vec<Action>,
    ) -> Result<Self, &'static str> {
        let mut l = Self {
            depth: 245,
            mate: 0,
            nodes: u64::MAX,
            time: u64::MAX,
            optimum: u64::MAX,
            movetime: false,
            infinite: false,
            ponder: false,
            filtered: false,
        };
        let (mut clock, mut inc, mut mtg) = (None, 0, 0);
        let mut tokens = args.split_ascii_whitespace();
        while let Some(key) = tokens.next() {
            match key {
                "ponder" => {
                    l.ponder = true;
                    continue;
                }
                "infinite" => {
                    l.infinite = true;
                    continue;
                }
                "searchmoves" => {
                    let mut allowed = vec![];
                    for token in tokens {
                        let &a = roots
                            .iter()
                            .find(|a| a.to_string() == token)
                            .ok_or("invalid_filter")?;
                        if !allowed.contains(&a) {
                            allowed.push(a)
                        }
                    }
                    if !allowed.is_empty() {
                        *roots = allowed;
                        l.filtered = true
                    }
                    break;
                }
                _ => {}
            }
            let v = tokens
                .next()
                .and_then(|v| v.parse::<u64>().ok())
                .ok_or("invalid_limit")?
                .min(u32::MAX as u64);
            match key {
                "depth" => l.depth = v.min(245) as i32,
                "mate" => l.mate = v.min(123) as i32,
                "nodes" => l.nodes = v.max(1),
                "movetime" => {
                    l.time = v.max(1);
                    l.movetime = true
                }
                "movestogo" => mtg = v.min(50),
                "wtime" | "btime" if key.starts_with('w') == (p.turn == White) => clock = Some(v),
                "winc" | "binc" if key.starts_with('w') == (p.turn == White) => inc = v,
                _ => {}
            }
        }
        if let Some(time) = clock {
            let moves = if mtg == 0 { 50 } else { mtg };
            let left = (time + inc * (moves - 1))
                .saturating_sub(options.overhead * (2 + moves))
                .max(1)
                * options.slow
                / 100;
            let ply = (2 * (p.full - 1) + p.turn as u32) as f64;
            let (opt, max) = if mtg == 0 {
                (
                    (0.008 + (ply + 3.).sqrt() / 250.) * left as f64,
                    (4. + ply / 12.).min(7.),
                )
            } else {
                (
                    (0.8 + ply / 128.) * left as f64 / mtg as f64,
                    (1.5 + 0.11 * mtg as f64).min(6.3),
                )
            };
            let opt = opt.min(time as f64 * if mtg == 0 { 0.2 } else { 0.8 });
            let mut maximum = (time * 8 / 10).saturating_sub(options.overhead).max(1);
            if !l.movetime && l.depth == 245 {
                maximum = maximum.min((opt * max) as u64).max(1);
                l.optimum = (opt * if options.ponder { 1.25 } else { 1. }) as u64;
            }
            if options.nodestime != 0 {
                l.nodes = l.nodes.min(maximum * options.nodestime)
            } else {
                l.time = l.time.min(maximum)
            }
        }
        Ok(l)
    }
}
struct Run {
    start: u64,
    limits: Limits,
    shared: Arc<Shared>,
    // A rules replay can install the next game while tables are building.
    game: Game,
    roots: Vec<Action>,
    tasks: Vec<Table>,
    search: Option<Search>,
    best: Answer,
    finished: bool,
}
pub struct Engine {
    codec: Codec,
    root: Game,
    options: Options,
    helpers: Vec<Helper>,
    store: Store,
    cache: Evaluator,
    scores: Scores,
    #[cfg(target_os = "wasi")]
    continuations: Arc<Continuations>,
    run: Option<Run>,
}
impl Engine {
    pub fn new() -> Option<Self> {
        Some(Self {
            codec: Codec::default(),
            root: Game::new(Position::parse(START)?),
            options: Options::default(),
            helpers: vec![],
            store: Store::default(),
            cache: Evaluator::new().ok()?,
            scores: Scores::new(1).ok()?,
            #[cfg(target_os = "wasi")]
            continuations: Continuations::new()?,
            run: None,
        })
    }
    pub fn active(&self) -> bool {
        self.run.is_some()
    }
    pub fn resize(&mut self, count: usize) -> bool {
        if self.active() {
            return false;
        }
        let n = count.clamp(1, MAX_THREADS) - 1;
        let Ok(scores) = self.scores.resized(n + 1) else {
            return false;
        };
        let old = self.helpers.len();
        self.helpers.truncate(n);
        for id in old + 1..=n {
            let Ok(h) = Helper::spawn(id) else {
                self.helpers.truncate(old);
                return false;
            };
            self.helpers.push(h)
        }
        self.scores = scores;
        true
    }
    pub fn threads(&self) -> usize {
        self.helpers.len() + 1
    }
    fn option(&mut self, args: &str, out: &mut impl FnMut(String)) {
        let args = args.strip_prefix("name ").unwrap_or(args);
        let (key, value) = args.split_once(" value ").unwrap_or((args, ""));
        let n = value.parse::<usize>().unwrap_or(1);
        match key.to_ascii_lowercase().as_str() {
            "threads" => {
                if !self.resize(n) {
                    out("error threads".into())
                }
            }
            "multipv" => self.options.multi = n.clamp(1, 500),
            "move overhead" => self.options.overhead = n.min(5000) as u64,
            "slow mover" => self.options.slow = n.clamp(10, 1000) as u64,
            "nodestime" => self.options.nodestime = n.min(10000) as u64,
            "ponder" => self.options.ponder = value == "true",
            "clear hash" | "uci_chess960" | "uci_analysemode" | "uci_limitstrength" | "uci_elo"
            | "skill level" | "contempt" | "analysis contempt" => {}
            _ => out(format!("No such option: {key}")),
        }
    }
    pub fn command(&mut self, line: &str, now: u64, mut out: impl FnMut(String)) -> bool {
        let line = line.trim();
        let (cmd, args) = line.split_once(' ').unwrap_or((line, ""));
        let args = args.trim();
        let p = &self.root.pos;
        match cmd {
            "quit" => {
                self.stop(now, &mut out);
                return false;
            }
            "stop" => self.stop(now, &mut out),
            "ponderhit" => {
                if let Some(run) = &mut self.run {
                    run.limits.ponder = false
                }
            }
            "isready" => out("readyok".into()),
            "uci" => {
                out(format!("id name Royal Chess 100 {}", crate::BUILD_ID));
                out("id author Royal Chess 100 and Stockfish contributors".into());
                out(format!(
                    "option name Threads type spin default 1 min 1 max {MAX_THREADS}"
                ));
                for option in [
                    "MultiPV type spin default 1 min 1 max 500",
                    "Move Overhead type spin default 10 min 0 max 5000",
                    "Slow Mover type spin default 100 min 10 max 1000",
                    "Ponder type check default false",
                    "nodestime type spin default 0 min 0 max 10000",
                    "Clear Hash type button",
                    "Contempt type spin default 24 min -100 max 100",
                    "Analysis Contempt type combo default Both var Off var White var Black var Both",
                    "Skill Level type spin default 20 min 0 max 20",
                    "UCI_Chess960 type check default false",
                    "UCI_AnalyseMode type check default false",
                    "UCI_LimitStrength type check default false",
                    "UCI_Elo type spin default 1350 min 1350 max 2850",
                ] {
                    out(format!("option name {option}"))
                }
                out("uciok".into())
            }
            "threads" => out(format!("threads: {}", self.threads())),
            "setoption" => self.option(args, &mut out),
            "ucinewgame" | "" => {}
            "rules" => out(format!(
                "rules: {}",
                self.codec.request(args, Some(&mut self.root))
            )),
            "position" if !self.active() => match Game::position(args) {
                Ok(root) => self.root = root,
                Err(e) => out(format!("error {e}")),
            },
            "fen" => out(format!("fen: {}", p.fen())),
            "flip" if !self.active() => self.root = Game::new(p.flipped()),
            "checkers" => out(format!(
                "checkers: {}",
                squares(p.checkers())
                    .map(|s| s.to_string())
                    .collect::<Vec<_>>()
                    .join(" ")
            )),
            "valid_moves" => {
                let mut moves = vec![];
                p.moves(&mut moves);
                let text = match p.outcome(!moves.is_empty(), false) {
                    Outcome::InsufficientMaterial => "insufficient_material".into(),
                    Outcome::Mate => "mate".into(),
                    _ => moves
                        .iter()
                        .filter_map(|a| {
                            if let Play(m) = a {
                                Some(move_name(*m, &moves))
                            } else {
                                None
                            }
                        })
                        .collect::<Vec<_>>()
                        .join(" "),
                };
                out(format!("valid_moves: {text}"))
            }
            "eval" if p.checkers() != 0 => out("Final evaluation: none (in check)".into()),
            "eval" => out(format!(
                "Final evaluation: {:.2} (white side)",
                (self.cache.evaluate(p, p.key(), &self.scores) * p.turn.sign()) as f64 / 206.
            )),
            "compiler" => out(format!(
                "Rust {} {}",
                std::env::consts::ARCH,
                crate::BUILD_ID
            )),
            "d" => {
                for r in (0..10).rev() {
                    out((0..10)
                        .map(|f| {
                            let s = Sq(10 * r + f);
                            p.at(s).letter(p.colour(s))
                        })
                        .collect())
                }
                out(format!("Fen: {}", p.fen()))
            }
            "go" if args.starts_with("perft ") => {
                let Some(depth) = args[6..].parse::<u32>().ok().filter(|d| *d <= 32) else {
                    out("error invalid_limit".into());
                    return true;
                };
                let mut total = u64::from(depth == 0);
                if depth > 0 {
                    let mut actions = vec![];
                    p.moves(&mut actions);
                    for &a in &actions {
                        if let Play(m) = a {
                            let mut child = *p;
                            child.play(a);
                            let count = child.perft(depth - 1);
                            out(format!("{}: {count}", move_name(m, &actions)));
                            total += count
                        }
                    }
                }
                out(format!("Nodes searched: {total}"))
            }
            "go" if !self.active() => {
                let (outcome, mut roots) = p.inspect(false);
                let limits = match Limits::parse(args, p, &self.options, &mut roots) {
                    Ok(v) => v,
                    Err(e) => {
                        out(format!("error {e}"));
                        return true;
                    }
                };
                let best = Answer {
                    line: roots.first().copied().into_iter().collect(),
                    score: if outcome == Outcome::Mate { -MATE } else { 0 },
                    depth: 0,
                };
                let finished = roots.is_empty();
                if finished {
                    out(best.info(1, 0, 0))
                }
                let shared = Arc::new(Shared::new(
                    limits.nodes,
                    self.threads(),
                    #[cfg(target_os = "wasi")]
                    self.continuations.clone(),
                ));
                let mut tasks = Table::needed(p);
                tasks.reverse();
                self.run = Some(Run {
                    start: now,
                    limits,
                    shared,
                    game: self.root.clone(),
                    roots,
                    tasks,
                    search: None,
                    best,
                    finished,
                })
            }
            "go" | "position" => out("error busy".into()),
            _ => out(format!("Unknown command: {line}")),
        }
        true
    }
    fn stop(&mut self, now: u64, out: &mut impl FnMut(String)) {
        let Some(mut run) = self.run.take() else {
            return;
        };
        run.shared.stop.store(true, Relaxed);
        let ms = now.saturating_sub(run.start).max(1);
        let mut helper = false;
        let depth = run.best.depth;
        if run.search.is_some() {
            for h in &self.helpers {
                if let Ok(answer) = h.result.recv()
                    && run.limits.depth == 245
                    && self.options.multi == 1
                    && answer.depth > 0
                    && (answer.depth > run.best.depth && answer.score >= run.best.score - 100
                        || answer.depth == run.best.depth && answer.score > run.best.score)
                {
                    run.best = answer;
                    helper = true;
                }
            }
        }
        let nodes = run.shared.nodes.load(Relaxed);
        if run.limits.movetime {
            out(format!(
                "info string completed {depth} nodes {nodes} ms {ms}"
            ))
        }
        if helper {
            out(run.best.info(1, nodes, ms))
        }
        out(run.best.best())
    }
    // Execute one bounded slice. The host pumps pending commands between slices.
    pub fn tick(&mut self, clock: impl Fn() -> u64, mut out: impl FnMut(String)) -> bool {
        let Some(run) = &mut self.run else {
            return false;
        };
        let start = clock();
        let p = &run.game.pos;
        loop {
            let now = clock();
            let ms = now.saturating_sub(run.start);
            if run.finished
                || run.shared.stop.load(Relaxed)
                || !run.limits.ponder && ms >= run.limits.time
            {
                if run.limits.ponder || run.limits.infinite {
                    return false;
                }
                self.stop(now, &mut out);
                return false;
            }
            if now - start >= 5 {
                return true;
            }
            if let Some(search) = &mut run.search {
                if search.step(&mut self.cache) {
                    run.best = search.answers[0].clone();
                    for (i, answer) in search.answers.iter().enumerate() {
                        out(answer.info(i + 1, run.shared.nodes.load(Relaxed), ms.max(1)))
                    }
                    run.finished = search.done || ms >= run.limits.optimum;
                }
                continue;
            }
            if let Some(&task) = run.tasks.last() {
                if ms >= run.limits.time.min(run.limits.optimum) / 2 || self.options.nodestime > 0 {
                    run.tasks.clear()
                } else {
                    match self.store.advance(task) {
                        Ok(true) => {
                            run.tasks.pop();
                        }
                        Ok(false) => {}
                        Err(()) => run.tasks.clear(),
                    }
                    continue;
                }
            }
            if let Some(t) = Table::root(p)
                && self.store.tables.ready(t)
                && self.store.tables.score(p, 0).is_some()
            {
                let mut answers = vec![];
                for &a in &run.roots {
                    let mut q = *p;
                    q.play(a);
                    let score = -self.store.tables.score(&q, 1).unwrap_or(0);
                    let k = q.king(White);
                    let d = q.king(Black);
                    let rank = if score >= MATE - 246 {
                        -(k.file().abs_diff(d.file()) as i32 + k.rank().abs_diff(d.rank()) as i32)
                    } else {
                        i32::from(score == 0 && q.half == 0)
                    };
                    answers.push((
                        rank,
                        Answer {
                            depth: 1,
                            score,
                            line: vec![a],
                        },
                    ));
                }
                answers.sort_by_key(|(rank, a)| (-a.score, -rank));
                run.best = answers[0].1.clone();
                if run.best.score == 0 && !run.limits.filtered {
                    out("info string tablebase draw".into())
                }
                for (i, (_, answer)) in answers.iter().take(self.options.multi).enumerate() {
                    out(answer.info(i + 1, 0, ms))
                }
                run.finished = true;
                continue;
            }
            let job = Job {
                game: run.game.clone(),
                roots: run.roots.clone(),
                tables: self.store.tables.clone(),
                scores: self.scores.clone(),
                shared: run.shared.clone(),
                depth: run.limits.depth,
                multi: self.options.multi,
                mate: run.limits.mate,
            };
            for h in &self.helpers {
                let _ = h.send.send(Box::new(job.clone()));
            }
            run.search = Some(Search::new(job, 0))
        }
    }
}
impl Drop for Engine {
    fn drop(&mut self) {
        if let Some(run) = &self.run {
            run.shared.stop.store(true, Relaxed)
        }
    }
}

#[test]
fn royal_table_distinguishes_mate_from_stalemate_under_a_root_filter() {
    // The king on c2 covers b1 and b2. Sb3 shuts the last escape on a2,
    // while Sb2 also checks a1. Both moves reach the halfmove limit.
    let mut engine = Engine::new().unwrap();
    for (fen, mate, stalemate) in [
        (
            "55/55/55/55/55/55/1S8/55/2K7/k9 w - S - 99 1",
            "b4b2",
            "b4b3",
        ),
        // Reuse the same table with a black prince on the opposite wing.
        (
            "9K/7k2/55/8t1/55/55/55/55/55/55 b - - - 99 1",
            "i7i9",
            "i7i8",
        ),
    ] {
        engine.command(&format!("position fen {fen}"), 0, |s| panic!("{s}"));
        for (filter, best, score) in [
            (stalemate.to_string(), stalemate, "score cp 0"),
            (format!("{stalemate} {mate}"), mate, "score mate 1"),
        ] {
            let mut lines = vec![];
            engine.command(&format!("go depth 1 searchmoves {filter}"), 0, |s| {
                lines.push(s)
            });
            assert!(!engine.tick(|| 0, |s| lines.push(s)));
            assert!(engine.store.tables.ready(Table::S));
            assert!(lines.iter().any(|s| s.contains(score)), "{lines:?}");
            assert_eq!(lines.last().unwrap(), &format!("bestmove {best}"));
            // A draw from a restricted choice is not proof of a drawn root.
            assert!(!lines.iter().any(|s| s.contains("tablebase draw")));
        }
    }
}

#[test]
fn installing_a_replay_before_the_first_slice_keeps_the_search_root() {
    // Ni8 mates on halfmove 100. The staged replay lacks the h8 knight
    // covering j9, so the very same move draws there.
    let mut engine = Engine::new().unwrap();
    let mut lines = vec![];
    for command in [
        "position fen 9k/7K2/7N2/6N3/55/55/55/55/55/N9 w - - - 99 1",
        r#"rules {"id":"next","op":"replay","position":{"fen":"55/7K1k/55/6N3/55/55/55/55/55/N9 b - - - 98 1"},"actions":["j9j10"]}"#,
        "go depth 1 searchmoves g7i8",
        r#"rules {"id":"use","op":"install","verified":"next"}"#,
    ] {
        engine.command(command, 0, |s| lines.push(s));
    }
    assert!(
        lines.last().unwrap().contains("\"installed\":true"),
        "{lines:?}"
    );
    let finish = |engine: &mut Engine, score: &str| {
        let mut lines = vec![];
        assert!(!engine.tick(|| 0, |s| lines.push(s)));
        assert!(lines[0].contains(score), "{lines:?}");
        assert_eq!(lines[1], "bestmove g7i8");
    };
    finish(&mut engine, "score mate 1");
    engine.command("go depth 1 searchmoves g7i8", 0, |s| panic!("{s}"));
    finish(&mut engine, "score cp 0");
}

#[test]
fn stopping_mid_multipv_keeps_the_last_completed_mate() {
    use std::cell::Cell;

    // The first allowed move stalemates. The second mates on halfmove 100.
    let mut engine = Engine::new().unwrap();
    for command in [
        "position fen 9k/7K2/7N2/6N3/55/55/55/55/55/N9 w - - - 99 1",
        "setoption name MultiPV value 2",
        "go infinite searchmoves a1c2 g7i8",
    ] {
        engine.command(command, 0, |s| panic!("{s}"));
    }
    // Advance one search step per tick so we can stop between PVs.
    let now = Cell::new(0);
    let clock = || {
        now.set(now.get() + 3);
        now.get()
    };
    let mut lines = vec![];
    for _ in 0..8 {
        assert!(engine.tick(clock, |s| lines.push(s)));
        if !lines.is_empty() {
            break;
        }
    }
    assert_eq!(lines.len(), 2);
    assert!(lines[0].contains("multipv 1 score mate 1") && lines[0].ends_with("pv g7i8"));
    assert!(lines[1].contains("multipv 2 score cp 0") && lines[1].ends_with("pv a1c2"));

    // A partial next iteration must not publish another ranking or fall
    // back to the first root when interrupted.
    assert!(engine.tick(clock, |s| panic!("{s}")));
    engine.command("stop", now.get(), |s| lines.push(s));
    assert_eq!(&lines[2..], ["bestmove g7i8"]);
    assert!(!engine.active());
}

#[test]
fn fake_clock_stop_and_ponder() {
    let mut e = Engine::new().unwrap();
    let mut lines = vec![];
    e.command("go ponder movetime 5", 10, |s| lines.push(s));
    e.command("isready", 13, |s| lines.push(s));
    e.command("ponderhit", 15, |s| lines.push(s));
    e.tick(|| 15, |s| lines.push(s));
    e.command("stop", 16, |s| lines.push(s));
    assert_eq!(lines[0], "readyok");
    assert_eq!(lines.iter().filter(|s| s.starts_with("best")).count(), 1);
}
