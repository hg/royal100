//! Classical evaluation. Only pawn-dependent terms use the pawn key alone.
use crate::{board::Position, geometry::*, psqt::MOBILITY};
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering::Relaxed},
};

#[derive(Default, Clone, Copy)]
struct Score(i32, i32);
impl Score {
    fn add(&mut self, (mg, eg): (i32, i32), n: i32) {
        self.0 += mg * n;
        self.1 += eg * n
    }
    fn pair(self) -> (i32, i32) {
        (self.0, self.1)
    }
}
fn n(b: Bits) -> i32 {
    b.count_ones() as i32
}
// Avoid variable 128-bit shifts in the pawn and piece loops.
struct Masks {
    ranks: [Bits; 10],
    files: [Bits; 10],
    ahead: [[Bits; 10]; 2],
    rings: [Bits; 100],
}
static MASKS: Masks = {
    let mut masks = Masks {
        ranks: [0; 10],
        files: [0; 10],
        ahead: [[0; 10]; 2],
        rings: [0; 100],
    };
    let mut i = 0;
    while i < 10 {
        masks.ranks[i] = 1023 << (i * 10);
        masks.files[i] = FILE_A << i;
        masks.ahead[White as usize][i] = ALL & (!0 << (10 * (i + 1)));
        masks.ahead[Black as usize][i] = (1 << (10 * i)) - 1;
        i += 1;
    }
    // The king's zone stays three squares wide and high, even on the edge.
    let inner = [1, 1, 2, 3, 4, 5, 6, 7, 8, 8];
    let mut i = 0;
    while i < masks.rings.len() {
        let center = Sq(inner[i / 10] * 10 + inner[i % 10]);
        masks.rings[i] = center.bit() | center.king();
        i += 1;
    }
    masks
};
fn rank(r: u8) -> Bits {
    MASKS.ranks[r as usize]
}
fn file(s: Sq) -> Bits {
    MASKS.files[s.file() as usize]
}
fn edge(v: u8) -> i32 {
    v.min(9 - v) as i32
}
fn dist(a: Sq, b: Sq) -> i32 {
    a.dist(b) as i32
}
fn manhattan(a: Sq, b: Sq) -> i32 {
    (a.file().abs_diff(b.file()) + a.rank().abs_diff(b.rank())) as i32
}
fn advance(c: Colour, b: Bits) -> Bits {
    if c == White { (b << 10) & ALL } else { b >> 10 }
}
fn ahead(c: Colour, s: Sq) -> Bits {
    MASKS.ahead[c as usize][s.rank() as usize]
}
fn ring(s: Sq) -> Bits {
    MASKS.rings[s.i()]
}
fn adjacent(b: Bits) -> Bits {
    ((b & !FILE_A) >> 1) | ((b & !(FILE_A << 9)) << 1)
}
fn attacks(c: Colour, b: Bits) -> Bits {
    adjacent(advance(c, b))
}
fn pawn_push_attacks(p: &Position, c: Colour, safe: Bits) -> Bits {
    let [one, two, three] = p.pawn_pushes(c, p.get(c, Pawn));
    attacks(c, (one | two | three) & safe)
}

#[test]
fn pawn_push_threats_respect_distance_blockers_and_landing_safety() {
    for (fen, threatens) in [
        // e2-e5 and e3-e5 both threaten f6.
        ("9k/55/55/55/5n4/55/55/55/4P5/K9 w - - - 0 1", true),
        ("9k/55/55/55/5n4/55/55/4P5/55/K9 w - - - 0 1", true),
        // A blocker on e4 stops the triple. A pawn on e4 cannot double.
        ("9k/55/55/55/5n4/55/4B5/55/4P5/K9 w - - - 0 1", false),
        ("9k/55/55/5n4/55/55/4P5/55/55/K9 w - - - 0 1", false),
    ] {
        let p = Position::parse(fen).unwrap();
        for p in [p, p.flipped()] {
            let target = p.of(Knight);
            let landing = Sq(10 * p.turn.relative(4) + 4);
            let hits = |safe| pawn_push_attacks(&p, p.turn, safe) & target != 0;
            assert_eq!(hits(ALL), threatens, "{}", p.fen());
            assert!(!hits(!landing.bit()), "{}", p.fen());
        }
    }
}

fn doubled(c: Colour, b: Bits) -> Bits {
    let a = advance(c, b);
    ((a & !FILE_A) >> 1) & ((a & !(FILE_A << 9)) << 1)
}
const CENTER: Bits = FILE_A * 0b0001111000;
// Repeat two ranks of alternating square colours five times.
const EVEN: Bits = (ALL / ((1 << 20) - 1)) * 0b1010101010_0101010101;

#[test]
fn evaluation_masks_cover_the_board() {
    for s in squares(ALL) {
        let center = Sq(s.rank().clamp(1, 8) * 10 + s.file().clamp(1, 8));
        assert_eq!(ring(s), center.bit() | center.king(), "{s}");
        for t in squares(ALL) {
            assert_eq!(rank(s.rank()) & t.bit() != 0, t.rank() == s.rank());
            assert_eq!(file(s) & t.bit() != 0, t.file() == s.file());
            assert_eq!(ahead(White, s) & t.bit() != 0, t.rank() > s.rank());
            assert_eq!(ahead(Black, s) & t.bit() != 0, t.rank() < s.rank());
        }
    }
}

#[test]
fn score_cache_handles_zero_keys_and_collisions() {
    let scores = Scores::new(1).unwrap();
    let helper = scores.clone();
    assert_eq!(scores.get_or_insert_with(0, || -31000), -31000);
    assert_eq!(helper.get_or_insert_with(0, || unreachable!()), -31000);

    // A different key in the same slot must replace the negative score.
    let collision = scores.0.len() as u64;
    assert_eq!(helper.get_or_insert_with(collision, || 31000), 31000);
    assert_eq!(scores.get_or_insert_with(0, || 42), 42);
}

#[test]
fn workers_can_replace_the_same_score_slot() {
    let scores = Scores::new(2).unwrap();
    std::thread::scope(|scope| {
        for (key, score) in [(0, 123), (scores.0.len() as u64, -456)] {
            let scores = &scores;
            scope.spawn(move || {
                for _ in 0..10000 {
                    assert_eq!(scores.get_or_insert_with(key, || score), score);
                }
            });
        }
    });
}

#[test]
fn opening_space_is_equal_for_both_sides() {
    // Each side has the same occupied second rank and two open ranks
    // ahead of it. Neither side should gain space just by changing colour.
    let p = Position::parse(crate::board::START).unwrap();
    let mut cache = Evaluator::new().unwrap();
    assert_eq!(cache.classical(&p), cache.classical(&p.flipped()));
}

#[test]
fn opening_the_last_four_squares_of_a_ray_preserves_mobility_credit() {
    // On e5 the bishop has 17 squares and the rook 18. A friendly pawn
    // on f6 or e6 counts as defended but hides four squares beyond it.
    for (piece, blockers) in [('B', "5P4"), ('R', "4P5"), ('Q', "4PP4")] {
        let mobility = |rank| {
            let fen = format!("8k1/9p/55/55/{rank}/4{piece}5/55/55/9P/1K8 w - - - 0 1");
            let p = Position::parse(&fen).unwrap();
            let us = Pawns::new(&p, White);
            let them = Pawns::new(&p, Black);
            Activity::new(&p, White, &us, &them).mobility.pair()
        };
        let blocked = mobility(blockers);
        let open = mobility("55");
        assert!(blocked.0 > 0 && blocked.1 > 0);
        assert!(
            open.0 >= blocked.0 && open.1 >= blocked.1,
            "{piece}: {blocked:?} to {open:?}"
        );
    }
}

#[test]
fn a_rook_trapped_by_a_central_king_is_penalized_on_either_wing() {
    // Each rook can slide three squares towards its king. Retaining
    // castling rights gives it another way out of the corner.
    let activity = |pawns, back, rights| {
        let fen = format!("4k5/55/55/55/55/55/55/55/{pawns}/{back} w {rights} - - 0 1");
        let p = Position::parse(&fen).unwrap();
        let us = Pawns::new(&p, White);
        let them = Pawns::new(&p, Black);
        Activity::new(&p, White, &us, &them).score.pair()
    };
    let trapped = activity("P9", "R3K5", "-");
    let can_castle = activity("P9", "R3K5", "Q");
    assert_eq!(trapped, activity("9P", "5K3R", "-"));
    assert_eq!(can_castle, activity("9P", "5K3R", "K"));
    assert!(trapped.0 < can_castle.0 && trapped.1 < can_castle.1);
}

#[test]
fn supported_minor_outposts_use_the_same_relative_ranks() {
    // d3 supports e4. The flipped knight on e7 has the same mobility,
    // pawn support and distance to its king. Try the far boundary as well.
    let activity = |p: &Position| {
        let us = Pawns::new(p, p.turn);
        let them = Pawns::new(p, !p.turn);
        Activity::new(p, p.turn, &us, &them).score.pair()
    };
    for fen in [
        "9k/55/55/55/55/55/4N5/3P6/55/K9 w - - - 0 1",
        "9k/55/55/4B5/3P6/55/55/55/55/K9 w - - - 0 1",
    ] {
        let p = Position::parse(fen).unwrap();
        assert_eq!(activity(&p), activity(&p.flipped()), "{fen}");
    }
}

#[test]
fn pinned_queen_retains_rays_for_threats() {
    let p = Position::parse("9k/r9/55/55/55/55/55/Q9/55/K9 w - - - 0 1").unwrap();
    let queen = first(p.of(Queen));
    let pawns = Pawns::default();
    let white = Activity::new(&p, White, &pawns, &pawns);
    assert_ne!(white.queen_rays, white.queen_attacks);
    assert_eq!(white.queen_rays, queen.attacks(Queen, p.all()));
}

#[test]
fn pawn_double_attacks_survive_king_moves_and_cache_replacement() {
    let mut cache = Evaluator::new().unwrap();
    let position = |king| {
        Position::parse(&format!(
            "9k/2p1p5/55/55/55/55/55/55/5P1P2/{king} w - - - 0 1"
        ))
        .unwrap()
    };
    let a = position("K9");
    let b = position("4K5");
    assert_eq!(a.pawn_key, b.pawn_key);
    let slot = a.pawn_key as usize & (PAWN_SLOTS - 1);
    let score = cache.classical(&a);
    cache.classical(&b);
    let pawns = &cache.pawns[slot].1;
    assert_eq!(pawns[0].double, Sq(26).bit());
    assert_eq!(pawns[1].double, Sq(73).bit());

    // Force an unrelated pawn structure into the same direct-mapped slot.
    let mut other = Position::parse(crate::board::START).unwrap();
    other.pawn_key = a.pawn_key ^ PAWN_SLOTS as u64;
    cache.classical(&other);
    assert_eq!(cache.classical(&a), score);
}

#[test]
fn wrong_bishop_draw_requires_an_edge_pawn_and_a_defender_at_the_corner() {
    // A bishop on c3 cannot control a10. Moving it to d3, moving the pawn
    // off the edge, or leaving the corner should restore normal evaluation.
    for (board, expected) in [
        ("k9/55/P9/55/55/55/55/2B7/55/5K4", Some(0)),
        ("1k8/55/P9/55/55/55/55/2B7/55/5K4", Some(0)),
        ("k9/55/P9/55/55/55/55/3B6/55/5K4", None),
        ("k9/55/1P8/55/55/55/55/2B7/55/5K4", None),
        ("2k7/55/P9/55/55/55/55/2B7/55/5K4", None),
    ] {
        let p = Position::parse(&format!("{board} w - - - 0 1")).unwrap();
        for p in [p, p.flipped()] {
            assert_eq!(special(&p), expected, "{}", p.fen());
            // This is an evaluation shortcut; play can still continue.
            assert_eq!(p.inspect(false).0, crate::board::Outcome::Live);
        }
    }
}

#[test]
fn edge_pawns_give_equal_shelter_on_both_wings() {
    // Mirror the king, shield and approaching pawn across the board.
    // Include a blocked storm and a file with two potential shields.
    let shelter = |p: &Position| {
        let us = Pawns::new(p, p.turn);
        let them = Pawns::new(p, !p.turn);
        let a = Activity::new(p, p.turn, &us, &them);
        let b = Activity::new(p, !p.turn, &them, &us);
        a.best_shelter(p, &b).pair()
    };
    for (left, right) in [("p9/P9", "9p/9P"), ("P9/P9", "9P/9P"), ("p9/55", "9p/55")] {
        let left =
            Position::parse(&format!("5k4/55/55/55/55/55/55/{left}/1K8 w - - - 0 1")).unwrap();
        let right =
            Position::parse(&format!("4k5/55/55/55/55/55/55/{right}/8K1 w - - - 0 1")).unwrap();
        let expected = shelter(&left);
        for p in [right, left.flipped(), right.flipped()] {
            assert_eq!(shelter(&p), expected, "{}", p.fen());
        }
    }
}

#[test]
fn castling_shelter_uses_the_kings_landing_square() {
    use crate::board::{Castle, Play};

    // The b- and i-pawns shelter c and h respectively. Changing only
    // the right must update the cached shelter even with the king still on e.
    let mut cache = Evaluator::new().unwrap();
    let mut shelter = |p: &Position, c| {
        cache.classical(p);
        let slot = (p.pawn_key as usize ^ p.king(c).i()) & (SHELTER_SLOTS - 1);
        cache.shelters[slot][c as usize].score.0
    };
    for right in ["K", "Q"] {
        let fen = format!("r3k4r/1p6p1/55/55/55/55/55/55/1P6P1/R3K4R w {right} - - 0 1");
        let white = Position::parse(&fen).unwrap();
        for p in [white, white.flipped()] {
            let c = p.turn;
            let castle = p
                .inspect(false)
                .1
                .into_iter()
                .find(|a| matches!(a, Play(m) if m.special == Castle))
                .unwrap();
            let mut after = p;
            after.play(castle);
            let mut without = p;
            without.castle[c as usize] = [None; 2];
            let expected = shelter(&after, c);
            assert!(expected > shelter(&without, c));
            assert_eq!(shelter(&p, c), expected, "{}", p.fen());
        }
    }
}

#[test]
fn a_castling_right_cannot_cancel_a_pawn_in_the_score_cache() {
    // The a1 castling right and the b3 pawn used the same key. With
    // White to move and no other rights their contributions cancelled.
    let a = Position::parse("9k/9p/55/55/55/55/55/1P8/55/R3K5 w Q - - 0 1").unwrap();
    let b = Position::parse("9k/9p/55/55/55/55/55/55/55/R3K5 w - - - 0 1").unwrap();
    let mut evaluator = Evaluator::new().unwrap();
    let mut pair = |first: &Position, second: &Position| {
        let scores = Scores::new(1).unwrap();
        [first, second].map(|p| evaluator.evaluate(p, p.key(), &scores))
    };
    let [with, without] = pair(&a, &b);
    assert_eq!(pair(&b, &a), [without, with]);
    assert_ne!(a.key(), b.key());
}

#[test]
fn cached_scores_respect_position_and_clock() {
    let scores = Scores::new(1).unwrap();
    let mut warm = Evaluator::new().unwrap();
    let mut evaluate = |p: &Position| warm.evaluate(p, p.key(), &scores);
    let fresh = |p: &Position| {
        Evaluator::new()
            .unwrap()
            .evaluate(p, p.key(), &Scores::new(1).unwrap())
    };
    let mut p = Position::parse(crate::board::START).unwrap();
    let score = evaluate(&p);
    assert_ne!(score, 0);
    p.half = 50;
    assert_eq!(evaluate(&p), score / 2);
    p.half = 0;
    for turn in [Black, White] {
        p.turn = turn;
        p.castle[turn as usize] = [None; 2];
        assert_eq!(evaluate(&p), fresh(&p));
    }

    // Changing only the king square must also invalidate cached shelter.
    for king in ["K9", "4K5", "9K"] {
        let fen = format!("9k/1pp7/55/55/55/55/55/55/4PPP3/{king} w - - - 0 1");
        let p = Position::parse(&fen).unwrap();
        assert_eq!(evaluate(&p), fresh(&p));
    }
}

#[derive(Default, Clone, Copy)]
struct Pawns {
    attacks: Bits,
    double: Bits,
    span: Bits,
    passed: Bits,
    score: Score,
    blocked: i32,
}
impl Pawns {
    fn new(p: &Position, c: Colour) -> Self {
        let ours = p.get(c, Pawn);
        let theirs = p.get(!c, Pawn);
        let danger = theirs | doubled(!c, theirs);
        let mut a = Self {
            attacks: attacks(c, ours),
            double: doubled(c, ours),
            span: attacks(c, ours),
            blocked: n(advance(c, ours) & danger),
            ..Self::default()
        };
        for s in squares(ours) {
            let r = c.relative(s.rank()) as usize;
            let front = ahead(c, s);
            let f = file(s);
            let sides = adjacent(f);
            let opposed = theirs & front & f != 0;
            let up = s.push(c);
            let block = theirs & up.bit();
            let stop = theirs & front & (f | sides);
            let lever = theirs & s.pawn(c);
            let push = theirs & up.pawn(c);
            let neighbours = ours & sides;
            let row = neighbours & rank(s.rank());
            let support = neighbours & rank(s.push(!c).rank());
            let backward = neighbours & ahead(!c, up) == 0 && push | block != 0;
            if !backward && block == 0 {
                a.span |= front & sides
            }
            if ours & front & f == 0
                && (stop == lever
                    || stop == push && n(row) >= n(push)
                    || stop == block && r >= 4 && advance(c, support) & !danger != 0)
            {
                a.passed |= s.bit()
            }
            let score = &mut a.score;
            if support | row != 0 {
                static CONNECTED: [i32; 9] = [0, 7, 8, 12, 29, 48, 86, 106, 126];
                let value = CONNECTED[r]
                    * (4 + 2 * i32::from(row != 0)
                        - 2 * i32::from(opposed)
                        - i32::from(block != 0))
                    / 2
                    + 21 * n(support);
                score.add((value, value * (r as i32 - 2) / 4), 1)
            } else if neighbours == 0
                && opposed
                && ours & ahead(!c, s) & f != 0
                && theirs & sides == 0
            {
                score.add((11, 56), -1)
            } else if neighbours == 0 || backward {
                score.add(if neighbours == 0 { (5, 15) } else { (9, 24) }, -1);
                if !opposed {
                    score.add((13, 27), -1)
                }
            }
            if support == 0 {
                if ours & s.push(!c).bit() != 0 {
                    score.add((11, 56), -1)
                }
                if n(lever) > 1 {
                    score.1 -= 56
                }
            }
        }
        a
    }
}
#[derive(Default, Clone, Copy)]
struct Shelter {
    key: u64,
    king: Option<Sq>,
    castle: [Option<Sq>; 2],
    score: Score,
}
const PAWN_SLOTS: usize = 8192;
const SHELTER_SLOTS: usize = 4096;
pub struct Evaluator {
    pawns: Vec<(u64, [Pawns; 2])>,
    // Shelter needs additional keys and must never be reused solely on
    // the basis of the pawn hash.
    shelters: Vec<[Shelter; 2]>,
}

// Only the static score before halfmove scaling is shared. The key and
// score occupy one atomic word, so readers never see a torn replacement.
#[derive(Clone)]
pub struct Scores(Arc<Vec<AtomicU64>>);

// The slot index already checks the low 16 bits of the position key.
// Use those bits for the clamped score and keep the rest of the key.
const KEY_MASK: u64 = !0xffff;
const EMPTY_SCORE: u64 = i16::MIN as u16 as u64;

impl Scores {
    fn slots(threads: usize) -> usize {
        // Pool the original per-worker budget, rounded to a power of two.
        let per_worker = if cfg!(target_arch = "wasm32") {
            1 << 16
        } else {
            1 << 17
        };
        per_worker * threads.min(8).next_power_of_two()
    }
    pub fn new(threads: usize) -> Result<Self, ()> {
        let slots = Self::slots(threads);
        let mut scores = Vec::new();
        scores.try_reserve_exact(slots).map_err(|_| ())?;
        scores.resize_with(slots, || AtomicU64::new(EMPTY_SCORE));
        Ok(Self(Arc::new(scores)))
    }
    pub fn resized(&self, threads: usize) -> Result<Self, ()> {
        // Shrinking the pool must not require another allocation.
        if self.0.len() >= Self::slots(threads) {
            Ok(self.clone())
        } else {
            Self::new(threads)
        }
    }
    fn get_or_insert_with(&self, key: u64, evaluate: impl FnOnce() -> i32) -> i32 {
        let slot = &self.0[key as usize & (self.0.len() - 1)];
        let stored = slot.load(Relaxed);
        if stored != EMPTY_SCORE && stored & KEY_MASK == key & KEY_MASK {
            return stored as i16 as i32;
        }
        let score = evaluate().clamp(-31000, 31000);
        slot.store((key & KEY_MASK) | score as u16 as u64, Relaxed);
        score
    }
}

impl Evaluator {
    pub fn new() -> Result<Self, ()> {
        let mut data = Vec::new();
        data.try_reserve_exact(PAWN_SLOTS).map_err(|_| ())?;
        data.resize(PAWN_SLOTS, Default::default());
        let mut shelters = Vec::new();
        shelters.try_reserve_exact(SHELTER_SLOTS).map_err(|_| ())?;
        shelters.resize(SHELTER_SLOTS, Default::default());
        Ok(Self {
            pawns: data,
            shelters,
        })
    }
    pub fn evaluate(&mut self, p: &Position, key: u64, scores: &Scores) -> i32 {
        let score = scores.get_or_insert_with(key, || {
            if let Some(v) = special(p) {
                v * p.turn.sign()
            } else {
                self.classical(p)
            }
        });
        score * (100 - p.half as i32).max(0) / 100
    }
    fn classical(&mut self, p: &Position) -> i32 {
        let entry = &mut self.pawns[p.pawn_key as usize & (PAWN_SLOTS - 1)];
        if entry.0 != p.pawn_key {
            *entry = (p.pawn_key, [Pawns::new(p, White), Pawns::new(p, Black)])
        }
        let pawns = &entry.1;
        let mut score = Score(p.psq[0], p.psq[1]);
        score.add(pawns[0].score.pair(), 1);
        score.add(pawns[1].score.pair(), -1);
        let material = p.non_pawn[0] + p.non_pawn[1];
        let lazy = (score.0 + score.1) / 2;
        if lazy.abs() > 2400 + material / 64
            && n(p.all()) > 6
            && n(p.side(White)) > 1
            && n(p.side(Black)) > 1
            && (material >= 12222 || p.of(Prince) | p.of(Princess) == 0)
        {
            return lazy * p.turn.sign();
        }
        let white = Activity::new(p, White, &pawns[0], &pawns[1]);
        let black = Activity::new(p, Black, &pawns[1], &pawns[0]);
        let mut blocked = pawns[0].blocked + pawns[1].blocked;
        if material < 12222 {
            blocked = -1
        }
        for (us, them) in [(&white, &black), (&black, &white)] {
            // King moves with unchanged pawns need not evict each other.
            let index = (p.pawn_key as usize ^ us.king.i()) & (SHELTER_SLOTS - 1);
            let entry = &mut self.shelters[index][us.c as usize];
            let castle = p.castle[us.c as usize];
            if entry.key != p.pawn_key || entry.king != Some(us.king) || entry.castle != castle {
                *entry = Shelter {
                    key: p.pawn_key,
                    king: Some(us.king),
                    castle,
                    score: us.best_shelter(p, them),
                };
            }
            score.add(
                us.evaluate(p, them, blocked, entry.score).pair(),
                us.c.sign(),
            )
        }
        let w = white.king;
        let b = black.king;
        if material == 0 && (p.get(White, Pawn) << 10) & p.get(Black, Pawn) != 0 {
            let nearest = |c| {
                squares(p.get(!c, Pawn))
                    .map(|s| dist(p.king(c), s))
                    .min()
                    .unwrap_or(10)
            };
            score.1 += 64 * (nearest(Black) - nearest(White)).clamp(-4, 4);
        }
        let outflank = w.file().abs_diff(b.file()) as i32 - w.rank().abs_diff(b.rank()) as i32;
        let both = p.of(Pawn) & (FILE_A * 15) != 0 && p.of(Pawn) & (FILE_A * 960) != 0;
        let complexity = 9 * n(pawns[0].passed | pawns[1].passed)
            + 12 * n(p.of(Pawn))
            + 9 * outflank
            + 21 * i32::from(both)
            + 24 * i32::from(w.rank() > 4 || b.rank() < 5)
            + 51 * i32::from(material == 0)
            - 43 * i32::from(outflank < 0 && !both)
            - 110;
        score.0 += score.0.signum() * (complexity + 50).clamp(-score.0.abs(), 0);
        score.1 += score.1.signum() * complexity.max(-score.1.abs());
        (score.0 + score.1) / 32 * 16 * p.turn.sign() + 28
    }
}
fn progress(s: Sq, k: Sq, d: Sq) -> i32 {
    let room = |king: u8, slider: u8| {
        if king == slider {
            slider.max(9 - slider)
        } else if king < slider {
            slider
        } else {
            9 - slider
        }
    };
    100 * (10 - room(d.file(), s.file()).min(room(d.rank(), s.rank())) as i32)
        + 80 * (4 - edge(d.file()).min(edge(d.rank())))
        - 30 * manhattan(k, d)
}
fn special(p: &Position) -> Option<i32> {
    if n(p.all()) > 4 {
        return None;
    }
    if n(p.of(Rook)) == 1 && n(p.of(Pawn)) == 1 {
        let r = first(p.of(Rook));
        let c = p.colour(r);
        let a = first(p.of(Pawn));
        if p.colour(a) == c {
            return None;
        }
        let goal = Sq(c.home() + a.file());
        let k = p.king(c);
        let d = p.king(!c);
        let delay = dist(k, goal) - dist(a, goal).max(dist(d, goal));
        let mut v = 1174 / (1 + delay.max(0)) + 40 * (dist(d, a) - dist(k, a));
        let hits = r.rook(p.all());
        if r.file() > a.file().min(d.file())
            && r.file() < a.file().max(d.file())
            && hits & file(r) & rank(d.rank()) != 0
        {
            v += 120
        }
        if ahead(!c, a) & file(a) & r.bit() != 0 {
            v += 260
        } else if r.rank() == goal.rank() && hits & goal.bit() != 0 {
            v += 170
        } else if dist(d, a) > 1 && hits & a.bit() != 0 {
            v += 300
        }
        if p.turn != c && (a.pawn(!c) & r.bit() != 0 || dist(d, r) == 1 && dist(k, r) > 1) {
            v = v.min(0)
        }
        return Some(c.sign() * v);
    }
    let c = if n(p.side(White)) == 1 { Black } else { White };
    if n(p.side(!c)) != 1 {
        return None;
    }
    let k = p.king(c);
    let d = p.king(!c);
    let extra = p.side(c) ^ k.bit();
    let v = match n(extra) {
        0 => 0,
        1 => {
            let s = first(extra);
            match p.at(s) {
                Knight | Bishop => 0,
                Queen | Rook if p.turn != c && dist(d, s) == 1 && dist(k, s) > 1 => 0,
                Queen | Rook => p.at(s).end_value() + progress(s, k, d),
                _ => return None,
            }
        }
        _ => {
            let a = first(extra);
            let b = last(extra);
            let edges = edge(d.file()) + edge(d.rank());
            if n(p.of(Bishop)) == 2 {
                if a.parity() == b.parity() {
                    return Some(0);
                }
                1830 + 100 * (8 - edges) - 40 * manhattan(k, d)
                    + 20 * n((a.bishop(p.all()) | b.bishop(p.all()) | k.king()) & d.king())
            } else if n(p.of(Knight)) == 2 {
                (400 - 28 * edges - 20 * dist(k, d) - 12 * (dist(a, d) + dist(b, d))
                    + 15 * n((a.knight() | b.knight() | k.king()) & d.king()))
                .max(1)
            } else if p.of(Bishop) != 0 && p.of(Pawn) != 0 {
                let corner = Sq((!c).home() + first(p.of(Pawn)).file());
                if edge(corner.file()) == 0
                    && corner.parity() != first(p.of(Bishop)).parity()
                    && dist(d, corner) <= 1
                {
                    0
                } else {
                    return None;
                }
            } else {
                return None;
            }
        }
    };
    Some(v * c.sign())
}
struct Activity<'a> {
    c: Colour,
    king: Sq,
    pawns: &'a Pawns,
    ring: Bits,
    area: Bits,
    pins: Bits,
    all: Bits,
    double: Bits,
    knight_attacks: Bits,
    bishop_attacks: Bits,
    rook_attacks: Bits,
    queen_attacks: Bits,
    queen_rays: Bits,
    mobility: Score,
    score: Score,
    attackers: i32,
    weight: i32,
    hits: i32,
}
impl<'a> Activity<'a> {
    fn new(p: &Position, c: Colour, pawns: &'a Pawns, enemy: &Pawns) -> Self {
        let king = p.king(c);
        let target = p.king(!c);
        let pins = p.pins(c);
        let own = p.get(c, Pawn);
        let blocked = own & advance(!c, p.all());
        let low = rank(c.relative(1)) | rank(c.relative(2));
        let area =
            ALL & !(blocked | own & low | king.bit() | p.get(c, Queen) | pins | enemy.attacks);
        let enemy_ring = ring(target) & !enemy.double;
        let mut activity = Self {
            c,
            king,
            pawns,
            area,
            pins,
            knight_attacks: 0,
            bishop_attacks: 0,
            rook_attacks: 0,
            queen_attacks: 0,
            queen_rays: 0,
            ring: ring(king) & !pawns.double,
            all: king.king() | pawns.attacks,
            double: pawns.double | (king.king() & pawns.attacks),
            attackers: n(ring(target) & pawns.attacks),
            weight: 0,
            hits: 0,
            mobility: Score::default(),
            score: Score::default(),
        };
        activity.pieces(p, Knight, enemy, enemy_ring);
        activity.pieces(p, Bishop, enemy, enemy_ring);
        activity.pieces(p, Rook, enemy, enemy_ring);
        activity.pieces(p, Queen, enemy, enemy_ring);
        activity.pieces(p, Princess, enemy, enemy_ring);
        activity.pieces(p, Prince, enemy, enemy_ring);
        activity.score.add(activity.mobility.pair(), 1);
        activity
    }
    // Specialize the inner loop for each piece and its attack generator.
    #[inline(always)]
    fn pieces(&mut self, p: &Position, kind: Kind, enemy: &Pawns, enemy_ring: Bits) {
        let Self {
            c,
            king,
            pawns,
            area,
            pins,
            ..
        } = *self;
        let target = p.king(!c);
        let own = p.get(c, Pawn);
        let blocked = own & advance(!c, p.all());
        let score = &mut self.score;
        let outposts = (rank(c.relative(3)) | rank(c.relative(4)) | rank(c.relative(5)))
            & pawns.attacks
            & !enemy.span;
        for s in squares(p.get(c, kind)) {
            let mut b = match kind {
                Bishop => s.bishop(p.all() ^ p.of(Queen)),
                Rook => s.rook(p.all() ^ p.of(Queen) ^ p.get(c, Rook)),
                _ => s.attacks(kind, p.all()),
            };
            if kind == Queen {
                // Threats against a lone queen use its rays even when pinned.
                self.queen_rays |= b;
            }
            if pins & s.bit() != 0 {
                let diag = s.lines(true) & king.bit() != 0;
                b &= (king.lines(diag) & s.lines(diag)) | king.bit();
            }
            self.double |= self.all & b;
            self.all |= b;
            match kind {
                Knight => self.knight_attacks |= b,
                Bishop => self.bishop_attacks |= b,
                Rook => self.rook_attacks |= b,
                Queen => self.queen_attacks |= b,
                _ => {}
            }
            if b & enemy_ring != 0 {
                self.attackers += 1;
                self.weight += [0, 0, 81, 52, 44, 0, 10, 0][kind as usize];
                self.hits += n(b & target.king())
            } else if kind == Rook && file(s) & enemy_ring != 0 {
                score.0 += 16
            } else if kind == Bishop
                && s.lines(true) & enemy_ring != 0
                && s.bishop(p.of(Pawn)) & enemy_ring != 0
            {
                score.0 += 24
            }
            let mob = n(b & area) as usize;
            // On the larger board a slider can exceed its last tuned entry.
            let bonuses = MOBILITY[(kind as usize - 2).min(3)];
            self.mobility.add(bonuses[mob.min(bonuses.len() - 1)], 1);
            match kind {
                Knight | Bishop => {
                    if outposts & s.bit() != 0 {
                        score.add(if kind == Knight { (56, 36) } else { (30, 23) }, 1)
                    } else if kind == Knight && outposts & b & !p.side(c) != 0 {
                        score.add((31, 22), 1)
                    }
                    if advance(!c, p.of(Pawn)) & s.bit() != 0 {
                        score.add((18, 3), 1)
                    }
                    score.add(if kind == Knight { (8, 9) } else { (6, 9) }, -dist(king, s));
                    if kind == Bishop {
                        let same = n(own & if s.parity() == 0 { EVEN } else { !EVEN });
                        score.add(
                            (3, 7),
                            -same * (i32::from(pawns.attacks & s.bit() == 0) + n(blocked & CENTER)),
                        );
                        score.add((4, 5), -n(s.lines(true) & p.get(!c, Pawn)));
                        score.0 += 45;
                    }
                }
                Rook => {
                    if file(s) & p.of(Queen) != 0 {
                        score.add((6, 11), 1)
                    }
                    if file(s) & own == 0 {
                        score.add(
                            if file(s) & p.get(!c, Pawn) == 0 {
                                (48, 29)
                            } else {
                                (19, 7)
                            },
                            1,
                        )
                    } else if mob <= 3 && (king.file() < 5) == (s.file() < king.file()) {
                        score.add((55, 13), -1 - i32::from(p.castle[c as usize] == [None; 2]))
                    }
                }
                Queen => {
                    let sliders =
                        s.lines(true) & p.get(!c, Bishop) | s.lines(false) & p.get(!c, Rook);
                    // The reference also counts a fully occupied royal
                    // path, even when the royal belongs to the queen's side.
                    let royals = s.royal() & (p.of(Prince) | p.of(Princess));
                    if royals != 0 && royals & !s.attacks(Prince, p.all()) != 0
                        || squares(sliders)
                            .any(|t| (s.between(t) & p.all() & !sliders).is_power_of_two())
                    {
                        score.add((56, 15), -1)
                    }
                    if c.relative(s.rank()) > 3 && enemy.span & s.bit() == 0 {
                        score.add((-2, 14), 1)
                    }
                }
                _ => {}
            }
        }
    }
    fn evaluate(&self, p: &Position, e: &Self, blocked: i32, shelter: Score) -> Score {
        static MINOR_THREAT: [(i32, i32); 9] = [
            (0, 0),
            (5, 32),
            (57, 41),
            (77, 56),
            (88, 119),
            (88, 119),
            (88, 119),
            (79, 161),
            (0, 0),
        ];
        static ROOK_THREAT: [(i32, i32); 9] = [
            (0, 0),
            (3, 46),
            (37, 68),
            (42, 60),
            (0, 38),
            (0, 38),
            (0, 38),
            (58, 41),
            (0, 0),
        ];
        static PASSED: [(i32, i32); 9] = [
            (0, 0),
            (10, 28),
            (17, 33),
            (15, 41),
            (62, 72),
            (168, 177),
            (276, 260),
            (384, 360),
            (492, 460),
        ];
        let mut score = self.score;
        let c = self.c;
        let own = p.get(c, Pawn);
        self.king_safety(p, e, &mut score, shelter);
        let pieces = p.side(!c) & !p.of(Pawn);
        let protected = e.pawns.attacks | (e.double & !self.double);
        let weak = p.side(!c) & !protected & self.all;
        let minor_attacks = self.knight_attacks | self.bishop_attacks;
        for s in squares((pieces & protected | weak) & minor_attacks) {
            score.add(MINOR_THREAT[p.at(s) as usize], 1)
        }
        for s in squares(weak & self.rook_attacks) {
            score.add(ROOK_THREAT[p.at(s) as usize], 1)
        }
        if weak & self.king.king() != 0 {
            score.add((24, 89), 1)
        }
        score.add((69, 36), n(weak & (!e.all | pieces & self.double)));
        score.0 += 14 * n(weak & e.queen_attacks);
        score.add((7, 7), n(e.all & !protected & self.all));
        let safe = !e.all | self.all;
        score.add((173, 94), n(attacks(c, own & safe) & pieces));
        score.add(
            (48, 39),
            n(pawn_push_attacks(p, c, !e.pawns.attacks & safe) & pieces),
        );
        if p.get(!c, Queen).is_power_of_two() {
            let q = first(p.get(!c, Queen));
            let safe = self.area & !protected;
            score.add((16, 11), n(self.knight_attacks & q.knight() & safe));
            let sliders = self.bishop_attacks & q.lines(true) | self.rook_attacks & q.lines(false);
            score.add((60, 18), n(sliders & e.queen_rays & safe & self.double))
        }
        let helpers = advance(c, own) & !p.side(!c) & (!e.double | self.all);
        for s in squares(self.pawns.passed & (!advance(!c, p.get(!c, Pawn)) | adjacent(helpers))) {
            let r = c.relative(s.rank()) as i32;
            score.add(PASSED[r as usize], 1);
            score.add((11, 8), -edge(s.file()));
            if r <= 2 {
                continue;
            }
            let w = 5 * r - 13;
            let block = s.push(c);
            score.1 +=
                (dist(e.king, block).min(5) * 19 / 4 - 2 * dist(self.king, block).min(5)) * w;
            if r != 8 {
                score.1 -= dist(self.king, block.push(c)).min(5) * w
            }
            if p.at(block) == Empty {
                let path = ahead(c, s) & file(s);
                let behind = ahead(!c, s) & file(s) & (p.of(Queen) | p.of(Rook));
                let mut danger = path | adjacent(path);
                if p.side(!c) & behind == 0 {
                    danger &= e.all
                }
                let mut k = if danger == 0 {
                    35
                } else if danger & path == 0 {
                    20
                } else if danger & block.bit() == 0 {
                    9
                } else {
                    0
                };
                if p.side(c) & behind != 0 || self.all & block.bit() != 0 {
                    k += 5
                }
                score.add((k, k), w)
            }
        }
        if blocked >= 0 {
            let mask = rank(c.relative(1)) | rank(c.relative(2)) | rank(c.relative(3));
            let safe = CENTER & mask & !own & !e.pawns.attacks;
            let mut behind = own | advance(!c, own);
            behind |= advance(!c, advance(!c, behind));
            let weight = n(p.side(c)) - 3 + blocked.min(9);
            score.0 += (n(safe) + n(behind & safe & !e.all)) * weight * weight / 16
        }
        score
    }
    fn best_shelter(&self, p: &Position, e: &Self) -> Score {
        let k = self.king;
        let c = self.c;
        let mut shelter = self.shelter(p, e, k);
        for &rook in p.castle[c as usize].iter().flatten() {
            let (destination, _) = crate::board::castle_squares(k, rook);
            let alt = self.shelter(p, e, destination);
            if alt.0 > shelter.0 {
                shelter = alt
            }
        }
        shelter.1 -= 16 * squares(p.get(c, Pawn)).fold(6, |a, s| a.min(dist(k, s)));
        shelter
    }
    fn king_safety(&self, p: &Position, e: &Self, score: &mut Score, shelter: Score) {
        let k = self.king;
        let c = self.c;
        score.add(shelter.pair(), 1);
        let weak = e.all & !self.double & (!self.all | k.king() | self.queen_attacks);
        let safe = !p.side(!c) & (!self.all | weak & e.double);
        let occ = p.all() ^ p.get(c, Queen);
        let r = k.rook(occ);
        let b = k.bishop(occ);
        let rook = r & safe & e.rook_attacks;
        let queen = (r | b) & e.queen_attacks & safe & !self.queen_attacks & !rook;
        let bishop = b & e.bishop_attacks & safe & !queen;
        let knight = k.knight() & e.knight_attacks;
        let mut danger = 0;
        let mut unsafe_checks = 0;
        for (checks, base, scale, other) in [
            (rook, 1084, 175, r & e.rook_attacks),
            (queen, 772, 145, 0),
            (bishop, 645, 150, b & e.bishop_attacks),
            (knight & safe, 792, 162, knight),
        ] {
            if checks == 0 {
                unsafe_checks |= other
            } else {
                danger += if checks.is_power_of_two() {
                    base
                } else {
                    base * scale / 100
                }
            }
        }
        let flank = FILE_A
            * match k.file() {
                0 => 7,
                1 | 2 => 15,
                3..=6 => 120,
                7 | 8 => 960,
                _ => 896,
            };
        let camp = flank & if c == White { (1 << 70) - 1 } else { ALL << 30 };
        let attack = n(e.all & camp) + n(e.all & e.double & camp);
        danger += e.attackers * e.weight
            + 185 * n(self.ring & weak)
            + 148 * n(unsafe_checks)
            + 98 * n(self.pins)
            + 69 * e.hits
            + 3 * attack * attack / 8
            + e.mobility.0
            - self.mobility.0
            - 873 * i32::from(p.get(!c, Queen) == 0)
            - 100 * i32::from(self.knight_attacks & k.king() != 0)
            - 6 * shelter.0 / 8
            - 4 * n(self.all & camp)
            + 37;
        if danger > 100 {
            score.add((danger * danger / 4096, danger / 16), -1)
        }
        if p.of(Pawn) & flank == 0 {
            score.add((17, 95), -1)
        }
        score.0 -= 8 * attack;
        if n(p.side(c)) == 1
            || n(p.all()) <= 6
                && n(p.of(Pawn)) <= 1
                && p.non_pawn[(!c) as usize] - p.non_pawn[c as usize]
                    + 124 * (n(p.get(!c, Pawn)) - n(p.get(c, Pawn)))
                    >= 451
        {
            let v = squares(p.side(!c) & (p.of(Rook) | p.of(Queen)))
                .fold(0, |v, s| v.max(progress(s, e.king, k)));
            score.add((v, v), -1);
            let royals = p.side(!c) & (p.of(Princess) | p.of(Prince));
            // Against a lone rook or minor the royal and king need to
            // approach together, even if they still have a supporting minor.
            let minors = p.of(Bishop) | p.of(Knight);
            if n(p.side(c)) == 2
                && p.side(c) & (minors | p.of(Rook)) != 0
                && royals.is_power_of_two()
                && n(p.side(!c)) <= 3
                && p.side(!c) & !(minors | royals | p.of(King)) == 0
            {
                let v = 70 * (8 - edge(k.file()) - edge(k.rank()))
                    - 55 * dist(e.king, k)
                    - 80 * dist(first(royals), k)
                    + 40 * n(e.all & k.king());
                score.add((v, v), -1);
            }
        }
    }
    fn shelter(&self, p: &Position, e: &Self, k: Sq) -> Score {
        const SHELTER: [[i32; 10]; 4] = [
            [-6, 81, 93, 58, 39, 18, 25, 25, 25, 0],
            [-43, 61, 35, -49, -29, -11, -63, -63, -63, 0],
            [-10, 75, 23, -2, 32, 3, -45, -45, -45, 0],
            [-39, -13, -29, -52, -48, -67, -166, -166, -166, 0],
        ];
        const STORM: [[i32; 10]; 4] = [
            [85, -289, -166, 97, 50, 45, 50, 50, 50, 0],
            [46, -25, 122, 45, 37, -10, 20, 20, 20, 0],
            [-6, 51, 168, 34, -2, -22, -14, -14, -14, 0],
            [-15, -11, 101, 4, 11, -15, -29, -29, -29, 0],
        ];
        static BLOCKED_STORM: [(i32, i32); 10] = [
            (0, 0),
            (0, 0),
            (76, 78),
            (-10, 15),
            (-7, 10),
            (-4, 6),
            (-1, 2),
            (0, 0),
            (0, 0),
            (0, 0),
        ];
        let c = self.c;
        let mask = p.of(Pawn) & !ahead(!c, k);
        let mut score = Score(5, 5);
        let mid = k.file().clamp(1, 8);
        for f in mid - 1..=mid + 1 {
            let nearest = |b: Bits| {
                let pawns = b & mask & MASKS.files[f as usize];
                if pawns == 0 {
                    0
                } else {
                    let s = if c == White {
                        first(pawns)
                    } else {
                        last(pawns)
                    };
                    c.relative(s.rank()) as usize
                }
            };
            let ours = nearest(p.side(c) & !e.pawns.attacks);
            let theirs = nearest(p.side(!c));
            let i = edge(f).min(3) as usize;
            score.0 += SHELTER[i][ours];
            if ours > 0 && ours + 1 == theirs {
                score.add(BLOCKED_STORM[theirs], -1)
            } else {
                score.0 -= STORM[i][theirs]
            }
        }
        score
    }
}
