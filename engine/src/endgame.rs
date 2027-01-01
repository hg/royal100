//! Retrograde distance tables. A cell below 128 is either unknown (zero)
//! or a proven distance plus one. The high bit marks a remaining reply count.
//! Construction can pause between batches; only finished buffers are published.
use crate::{board::Position, geometry::*};
use std::sync::Arc;

pub const MATE: i32 = 32000;
const WIN: i32 = 10000;
const ESC: u8 = 128;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Table {
    Q,
    R,
    S,
    P,
    BN,
    BB,
    NN,
    RvN,
    NvR,
}
use Table::*;
impl Table {
    fn kinds(self) -> (Kind, Kind) {
        match self {
            Q => (Queen, Empty),
            R => (Rook, Empty),
            S => (Prince, Empty),
            P => (Pawn, Empty),
            BN => (Bishop, Knight),
            BB => (Bishop, Bishop),
            NN => (Knight, Knight),
            RvN | NvR => (Rook, Knight),
        }
    }
    fn count(self) -> usize {
        match self {
            P => 800_000,
            Q | R | S => 300_000,
            _ => 30_000_000,
        }
    }
    fn duel(self) -> bool {
        matches!(self, RvN | NvR)
    }
    fn single(self) -> bool {
        matches!(self, Q | R | S)
    }
    pub fn root(p: &Position) -> Option<Self> {
        if p.pending || p.can_castle() || p.king(White).dist(p.king(Black)) <= 1 {
            return None;
        }
        let extra = p.all() & !p.of(King);
        match extra.count_ones() {
            1 => match p.at(first(extra)) {
                Queen => Some(Q),
                Rook => Some(R),
                Princess | Prince => Some(S),
                Pawn => Some(P),
                _ => None,
            },
            2 if p.of(Rook) != 0
                && p.of(Knight) != 0
                && p.colour(first(extra)) != p.colour(last(extra)) =>
            {
                Some(RvN)
            }
            2 if p.colour(first(extra)) == p.colour(last(extra))
                && extra == p.of(Bishop) | p.of(Knight) =>
            {
                match p.of(Knight).count_ones() {
                    2 => Some(NN),
                    1 => Some(BN),
                    _ if first(extra).parity() != last(extra).parity() => Some(BB),
                    _ => None,
                }
            }
            _ => None,
        }
    }
    pub fn needed(p: &Position) -> Vec<Table> {
        match Self::root(p) {
            Some(P) => vec![Q, R, P],
            Some(RvN) => vec![R, RvN, NvR],
            Some(t) => vec![t],
            None if (4..=5).contains(&p.all().count_ones()) => {
                let mut tasks = vec![];
                if p.pending || p.of(Queen) | p.of(Pawn) != 0 {
                    tasks.push(Q)
                }
                if p.of(Rook) | p.of(Pawn) != 0 {
                    tasks.push(R)
                }
                if p.of(Princess) | p.of(Prince) != 0 {
                    tasks.push(S)
                }
                tasks
            }
            _ => vec![],
        }
    }
}

// Reflect the first piece to the lower left triangle. Diagonal anchors
// have two equivalent orientations; mark both when discovering a win.
const fn transform(s: Sq, v: u8) -> Sq {
    const MAP: [[Sq; 100]; 8] = {
        let mut map = [[Sq(0); 100]; 8];
        let mut i = 0;
        while i < 800 {
            map[i / 100][i % 100] = reflect(Sq((i % 100) as u8), (i / 100) as u8);
            i += 1;
        }
        map
    };
    MAP[v as usize][s.i()]
}
const fn reflect(s: Sq, v: u8) -> Sq {
    let x = if v & 1 != 0 { 9 - s.file() } else { s.file() };
    let y = if v & 2 != 0 { 9 - s.rank() } else { s.rank() };
    Sq(if v & 4 != 0 { 10 * x + y } else { 10 * y + x })
}
const ANCHORS: [Sq; 15] = [
    Sq(0),
    Sq(1),
    Sq(11),
    Sq(2),
    Sq(12),
    Sq(22),
    Sq(3),
    Sq(13),
    Sq(23),
    Sq(33),
    Sq(4),
    Sq(14),
    Sq(24),
    Sq(34),
    Sq(44),
];
static VIEWS: [(u8, u8); 100] = {
    let mut a = [(0, 0); 100];
    let mut i = 0;
    while i < 100 {
        let s = Sq(i as u8);
        let mut v = (s.file() >= 5) as u8 + 2 * (s.rank() >= 5) as u8;
        let t = transform(s, v);
        if t.rank() > t.file() {
            v += 4
        }
        let t = transform(s, v);
        a[i] = (t.file() * (t.file() + 1) / 2 + t.rank(), v);
        i += 1;
    }
    a
};

#[derive(Clone, Copy)]
struct State {
    a: Sq,
    k: Sq,
    b: Sq,
    d: Sq,
    attack: bool,
}
impl State {
    fn view(self, v: u8) -> Self {
        Self {
            a: transform(self.a, v),
            k: transform(self.k, v),
            b: transform(self.b, v),
            d: transform(self.d, v),
            ..self
        }
    }
    fn key(self, table: Table) -> usize {
        let (slot, view) = VIEWS[self.a.i()];
        self.index(table, slot as usize, view)
    }
    #[inline]
    fn index(self, table: Table, slot: usize, view: u8) -> usize {
        // Most predecessors keep the primary piece on its canonical square.
        let (k, b, d) = if view == 0 {
            (self.k, self.b, self.d)
        } else {
            (
                transform(self.k, view),
                transform(self.b, view),
                transform(self.d, view),
            )
        };
        let mut key = slot * 100 + k.i();
        if !table.single() {
            key = key * 100 + b.i()
        }
        (key * 100 + d.i()) * 2 + self.attack as usize
    }
    fn decode(mut key: usize, table: Table) -> Self {
        let attack = key % 2 == 1;
        let d = Sq((key / 2 % 100) as u8);
        key /= 200;
        let mut b = Sq(0);
        if !table.single() {
            b = Sq((key % 100) as u8);
            key /= 100
        }
        Self {
            a: ANCHORS[key / 100],
            k: Sq((key % 100) as u8),
            b,
            d,
            attack,
        }
    }
    fn replies(self, t: Table) -> u8 {
        let Self { a, k, b, d, .. } = self;
        if t == NvR {
            let kings = k.king() & !(d.king() | d.bit() | a.bit() | b.knight());
            let mut rooks = a.rook(k.bit() | d.bit() | b.bit()) & !(k.bit() | d.bit());
            if b.knight() & k.bit() != 0 {
                rooks &= b.bit()
            }
            return (kings.count_ones() + rooks.count_ones()) as u8;
        }
        let (x, y) = t.kinds();
        let mut attacked = k.king() | k.bit();
        let mut extra = 0;
        let second = if t.single() { 0 } else { b.bit() };
        attacked |= a.attacks(x, k.bit() | second);
        if t == RvN {
            attacked |= b.bit();
            let mut knights = b.knight() & !(k.bit() | d.bit());
            if a.rook(k.bit()) & d.bit() != 0 {
                knights &= a.between(d) | a.bit()
            }
            extra = knights.count_ones();
        } else if !t.single() {
            attacked |= b.attacks(y, k.bit() | a.bit())
        }
        ((d.king() & !attacked).count_ones() + extra) as u8
    }
}
#[derive(Default, Clone)]
pub struct Tables {
    complete: [Arc<Vec<u8>>; 9],
}
impl Tables {
    pub fn ready(&self, t: Table) -> bool {
        !self.complete[t as usize].is_empty()
    }
    fn probe(&self, t: Table, s: State) -> u8 {
        let i = if t == P {
            pawn_index(s.a, s.k, s.d, s.attack)
        } else {
            s.key(t)
        };
        self.complete[t as usize][i].wrapping_sub(1)
    }
    pub fn score(&self, p: &Position, ply: i32) -> Option<i32> {
        let t = Table::root(p)?;
        if !self.ready(t) || t == RvN && !self.ready(NvR) {
            return None;
        }
        let extra = p.all() & !p.of(King);
        let a = first(if t.single() { extra } else { p.of(t.kinds().0) });
        let owner = p.colour(a);
        let attack = p.turn == owner;
        let mut s = State {
            a,
            k: p.king(owner),
            b: if t.single() || t == P {
                Sq(0)
            } else {
                first(extra ^ a.bit())
            },
            d: p.king(!owner),
            attack,
        };
        if t == P {
            s = s.view(u8::from(a.file() >= 5) + 2 * owner as u8)
        }
        let remaining = 100 - p.half as i32;
        let sign = if attack { 1 } else { -1 };
        let n = self.probe(t, s) as i32;
        if n <= remaining {
            return Some(if n == 0 {
                -MATE + ply
            } else {
                sign * match t {
                    P => WIN + (1 + s.a.rank() as i32) * 101 - n,
                    RvN => WIN + 100 - n,
                    _ => MATE - ply - n,
                }
            });
        }
        if t == RvN {
            let n = self.probe(NvR, s) as i32;
            if n <= remaining {
                return Some(-sign * (MATE - ply - n));
            }
        }
        Some(0)
    }
}

#[derive(Default)]
pub struct Store {
    pub tables: Tables,
    builders: [Option<Builder>; 9],
}
impl Store {
    // A single call does at most one seed plane or one batch of reverse edges.
    pub fn advance(&mut self, t: Table) -> Result<bool, ()> {
        if self.tables.ready(t) {
            return Ok(true);
        }
        let slot = &mut self.builders[t as usize];
        if slot.is_none() {
            *slot = Some(Builder::new(t)?)
        }
        let b = slot.as_mut().unwrap();
        match b.advance(&self.tables) {
            Ok(true) => {
                self.tables.complete[t as usize] = Arc::new(slot.take().unwrap().cells);
                Ok(true)
            }
            Ok(false) => Ok(false),
            Err(()) => {
                *slot = None;
                Err(())
            }
        }
    }
}
struct Builder {
    t: Table,
    cells: Vec<u8>,
    current: Vec<u32>,
    next: Vec<u32>,
    seed: usize,
    cursor: usize,
    dist: u8,
}
// Two queues per table can remain live across interruptions. Bound each
// to 32 MiB, including Vec growth, and fail before mutating a batch.
fn reserve_frontier(queue: &mut Vec<u32>, extra: usize) -> Result<(), ()> {
    const LIMIT: usize = (32 << 20) / size_of::<u32>();
    let needed = queue.len() + extra;
    if needed > LIMIT {
        return Err(());
    }
    if needed > queue.capacity() {
        let capacity = needed.next_power_of_two();
        queue
            .try_reserve_exact(capacity - queue.len())
            .map_err(|_| ())?;
    }
    Ok(())
}
impl Builder {
    fn new(t: Table) -> Result<Self, ()> {
        let mut cells = vec![];
        cells.try_reserve_exact(t.count()).map_err(|_| ())?;
        Ok(Self {
            t,
            cells,
            current: vec![],
            next: vec![],
            seed: 0,
            cursor: 0,
            dist: 0,
        })
    }
    fn advance(&mut self, tables: &Tables) -> Result<bool, ()> {
        if self.cells.len() < self.t.count() {
            self.cells
                .resize((self.cells.len() + 1_000_000).min(self.t.count()), 0);
            return Ok(false);
        }
        if self.t == P {
            self.solve_pawn(tables)?;
            self.seed += 1;
            return Ok(self.seed == 40);
        }
        if self.seed < 1500 {
            reserve_frontier(&mut self.current, 10_000)?;
            reserve_frontier(&mut self.next, 10_000)?;
            self.seed_mates(
                ANCHORS[self.seed / 100],
                Sq((self.seed % 100) as u8),
                tables,
            );
            self.seed += 1;
            return Ok(false);
        }
        let end = (self.cursor + 2048).min(self.current.len());
        // At most two bishops (2×17) and a king (8) can move back.
        // Each predecessor can also insert its diagonal reflection.
        reserve_frontier(&mut self.next, (end - self.cursor) * 84)?;
        while self.cursor < end {
            self.expand(self.current[self.cursor] as usize);
            self.cursor += 1;
        }
        if self.cursor == self.current.len() {
            std::mem::swap(&mut self.current, &mut self.next);
            self.next.clear();
            self.cursor = 0;
            self.dist += 1;
        }
        Ok(self.dist == 100 || self.current.is_empty())
    }
    fn seed_mates(&mut self, a: Sq, k: Sq, tables: &Tables) {
        if a == k {
            return;
        }
        let (x, y) = self.t.kinds();
        let zone = k.king() | k.bit();
        let ray = a.rook(k.bit());
        for b in squares(if self.t.single() {
            1
        } else {
            ALL & !(a.bit() | k.bit())
        }) {
            if self.t == BB && a.parity() == b.parity() {
                continue;
            }
            let second = if self.t.single() { 0 } else { b.bit() };
            let defenders = ALL & !(zone | a.bit() | second);
            let checks = a.attacks(x, k.bit() | second);
            let knight_check = b.knight() & k.bit() != 0;
            let checked = match self.t {
                NvR if !knight_check => 0,
                NvR => !checks,
                RvN if knight_check => 0,
                RvN => checks,
                _ => checks | b.attacks(y, k.bit() | a.bit()),
            };
            for d in squares(defenders & checked) {
                let state = State {
                    a,
                    k,
                    b,
                    d,
                    attack: self.t == NvR,
                };
                if state.replies(self.t) == 0 {
                    let key = state.key(self.t);
                    self.cells[key] = 1;
                    self.current.push(key as u32);
                }
            }
            if self.t == RvN && (zone | ray) & second != 0 {
                for d in squares(defenders & !checks) {
                    let s = State {
                        a,
                        k,
                        b,
                        d,
                        attack: false,
                    };
                    if zone & second != 0
                        && d.king() & second == 0
                        && tables.probe(R, State { k: b, ..s }) <= 100
                        || ray & second != 0
                            && a.between(b) & d.bit() == 0
                            && tables.probe(R, State { a: b, ..s }) <= 100
                    {
                        let key = s.key(RvN) + 1;
                        self.cells[key] = 2;
                        self.next.push(key as u32);
                    }
                }
            }
        }
    }
    #[inline]
    fn parent(&mut self, s: State, i: usize) {
        let cell = &mut self.cells[i];
        if *cell != 0 && *cell < ESC {
            return;
        }
        if s.attack != (self.t != NvR) {
            if *cell == 0 {
                *cell = ESC + s.replies(self.t)
            }
            if *cell <= ESC {
                return;
            }
            *cell -= 1;
            if *cell != ESC {
                return;
            }
        }
        *cell = self.dist + 2;
        self.next.push(i as u32);
        let (slot, v) = VIEWS[s.a.i()];
        let anchor = ANCHORS[slot as usize];
        if anchor.file() == anchor.rank() {
            let mirror = s.index(self.t, slot as usize, v ^ 4);
            if mirror != i {
                self.cells[mirror] = self.dist + 2;
                self.next.push(mirror as u32)
            }
        }
    }
    fn expand(&mut self, index: usize) {
        let s = State::decode(index, self.t);
        let State { a, k, b, d, attack } = s;
        let parent = State {
            attack: !attack,
            ..s
        };
        let second = if self.t.single() { 0 } else { b.bit() };
        // The queue stores canonical states. When the primary piece stays
        // put, flip the turn bit and replace only the moved square's digit.
        let parent_index = index ^ 1;
        let second_base = parent_index - 200 * b.i();
        if attack {
            if self.t.duel() {
                for from in squares(b.knight() & !(k.bit() | d.bit() | a.bit() | k.knight())) {
                    self.parent(State { b: from, ..parent }, second_base + 200 * from.i());
                }
                if k.knight() & second != 0 {
                    return;
                }
            }
            let defender_base = parent_index - 2 * d.i();
            for from in squares(d.king() & !(k.king() | k.bit() | a.bit() | second)) {
                self.parent(State { d: from, ..parent }, defender_base + 2 * from.i())
            }
            return;
        }
        let (x, mut y) = self.t.kinds();
        if self.t.duel() {
            y = Empty
        }
        let checks = d.attacks(y, k.bit() | a.bit());
        if checks & second == 0 {
            let occupied = k.bit() | second | d.bit();
            for from in
                squares(a.attacks(x, occupied) & !(occupied | d.attacks(x, k.bit() | second)))
            {
                let state = State { a: from, ..parent };
                self.parent(state, state.key(self.t))
            }
        }
        let king_stride = if self.t.single() { 200 } else { 20_000 };
        let king_base = parent_index - king_stride * k.i();
        for from in squares(k.king() & !(d.king() | d.bit() | a.bit() | second)) {
            if (a.attacks(x, from.bit() | second) | b.attacks(y, from.bit() | a.bit())) & d.bit()
                == 0
            {
                self.parent(
                    State { k: from, ..parent },
                    king_base + king_stride * from.i(),
                )
            }
        }
        let occupied = k.bit() | a.bit() | d.bit();
        for from in squares(b.attacks(y, occupied) & !(occupied | checks)) {
            if a.attacks(x, k.bit() | from.bit()) & d.bit() == 0 {
                self.parent(State { b: from, ..parent }, second_base + 200 * from.i())
            }
        }
    }
    // Work from the promotion rank down: all destination planes of a push
    // are already complete, and their distance starts a new halfmove budget.
    fn solve_pawn(&mut self, tables: &Tables) -> Result<(), ()> {
        let slot = 39 - self.seed;
        let a = Sq((slot / 5 * 10 + 10 + slot % 5) as u8);
        let attacks = a.pawn(White);
        self.current.clear();
        self.next.clear();
        self.current.try_reserve(20_000).map_err(|_| ())?;
        self.next.try_reserve(10_000).map_err(|_| ())?;
        for k in squares(ALL ^ a.bit()) {
            let zone = k.king() | k.bit();
            for d in squares(ALL & !(zone | a.bit())) {
                let i = pawn_index(a, k, d, false);
                let replies = (d.king() & !(zone | attacks)).count_ones() as u8;
                self.cells[i] = ESC + replies;
                if attacks & d.bit() != 0 {
                    if replies == 0 {
                        self.cells[i] = 1;
                        self.current.push(i as u32)
                    }
                    continue;
                }
                let mut to = a;
                for _ in 0..4u8.saturating_sub(a.rank()).max(1) {
                    to = to.push(White);
                    if to == k || to == d {
                        break;
                    }
                    let wins = if to.rank() == 9 {
                        let s = State {
                            a: to,
                            k,
                            b: a,
                            d,
                            attack: false,
                        };
                        tables.probe(Q, s) <= 100 || tables.probe(R, s) <= 100
                    } else {
                        matches!(self.cells[pawn_index(to, k, d, false)], 1..=101)
                    };
                    if wins {
                        self.cells[i + 1] = 2;
                        self.next.push((i + 1) as u32);
                        break;
                    }
                }
            }
        }
        self.current.append(&mut self.next);
        let mut cursor = 0;
        while cursor < self.current.len() {
            let i = self.current[cursor] as usize;
            cursor += 1;
            let dist = self.cells[i] + 1;
            if dist > 101 {
                break;
            }
            let k = Sq((i / 200 % 100) as u8);
            let d = Sq((i / 2 % 100) as u8);
            if i % 2 == 1 {
                for from in squares(d.king() & !(k.king() | k.bit() | a.bit())) {
                    let j = pawn_index(a, k, from, false);
                    if self.cells[j] > ESC {
                        self.cells[j] -= 1;
                        if self.cells[j] == ESC {
                            self.cells[j] = dist;
                            self.current.push(j as u32)
                        }
                    }
                }
            } else if attacks & d.bit() == 0 {
                for from in squares(k.king() & !(d.king() | d.bit() | a.bit())) {
                    let j = pawn_index(a, from, d, true);
                    if self.cells[j] == 0 {
                        self.cells[j] = dist;
                        self.current.push(j as u32)
                    }
                }
            }
        }
        Ok(())
    }
}
fn pawn_index(a: Sq, k: Sq, d: Sq, attack: bool) -> usize {
    let slot = (a.rank() - 1) * 5 + a.file();
    ((slot as usize * 100 + k.i()) * 100 + d.i()) * 2 + attack as usize
}

#[cfg(test)]
const UNDERPROMOTION: &str = "55/k1P7/2K7/55/55/55/55/55/55/55 w - - - 99 1";

#[cfg(test)]
static PAWN_TABLES: std::sync::LazyLock<Tables> = std::sync::LazyLock::new(|| {
    let p = Position::parse(UNDERPROMOTION).unwrap();
    let mut store = Store::default();
    for t in Table::needed(&p) {
        while !store.advance(t).unwrap() {}
    }
    store.tables
});

#[test]
fn pawn_table_counts_long_pushes_as_one_move_in_a_race() {
    // Only reaching a5 immediately puts the pawn beyond the king's reach.
    // One tempo remains before the draw, ruling out king moves as well.
    for (fen, winning) in [
        ("55/55/55/55/55/55/55/2k7/P9/K9 w - - - 99 1", "a2a5"),
        ("55/55/55/55/55/55/55/Pk8/55/K9 w - - - 99 1", "a3a5"),
    ] {
        let p = Position::parse(fen).unwrap();
        assert!(PAWN_TABLES.score(&p, 0).unwrap() > WIN);
        let mut wins = vec![];
        for action in p.inspect(false).1 {
            let mut child = p;
            child.play(action);
            if PAWN_TABLES.score(&child, 1).unwrap() < 0 {
                wins.push(action.to_string());
            }
        }
        assert_eq!(wins, [winning]);
    }
}

#[test]
fn pawn_table_counts_the_king_manoeuvre_before_promotion() {
    use crate::board::Outcome;

    // Play forward to the clock or promotion, independently of the tables.
    // With the clock reset, a rook or queen wins against a bare king
    // unless the move stalemates or the king can take the new piece.
    fn wins(p: Position, owner: Colour) -> bool {
        let (outcome, moves) = p.inspect(false);
        match outcome {
            Outcome::Mate => return p.turn != owner,
            Outcome::Live => {}
            _ => return false,
        }
        if p.of(Pawn) == 0 {
            assert_eq!(p.half, 0);
            assert_ne!(p.of(Queen) | p.of(Rook), 0);
            return !moves
                .iter()
                .any(|a| matches!(a, crate::board::Play(m) if p.captured(*m) != Empty));
        }
        let can_win = |a| {
            let mut child = p;
            child.play(a);
            wins(child, owner)
        };
        if p.turn == owner {
            moves.into_iter().any(can_win)
        } else {
            moves.into_iter().all(can_win)
        }
    }

    // With White's king on e8, Black has no move. White to move needs
    // five plies: step aside, force the king off e10, then guard e10
    // before promoting. After Kd8 Black must move and four plies suffice.
    for (king, turn, plies) in [("4K5", "w", 5), ("3K6", "b", 4)] {
        let fen = format!("4k5/4P5/{king}/55/55/55/55/55/55/55 {turn} - - - 0 1");
        let p = Position::parse(&fen).unwrap();
        for (mut p, owner) in [(p, White), (p.flipped(), Black)] {
            for left in [plies - 1, plies] {
                p.half = 100 - left;
                let won = wins(p, owner);
                assert_eq!(won, left == plies, "{}", p.fen());
                let score = PAWN_TABLES.score(&p, 0).unwrap();
                let sign = if owner == p.turn { 1 } else { -1 };
                assert_eq!(score.signum(), if won { sign } else { 0 }, "{}", p.fen());
            }
        }
    }
}

#[test]
fn pawn_table_finds_the_only_winning_underpromotion_at_halfmove_99() {
    use crate::board::Outcome;

    // c10=Q takes away a8, Black's last flight square. c10=R leaves it
    // open and the pawn move resets the budget for the ensuing rook mate.
    let p = Position::parse(UNDERPROMOTION).unwrap();
    let tables = &*PAWN_TABLES;
    let score = tables.score(&p, 0).unwrap();
    assert!((WIN..MATE - 100).contains(&score));
    // Same ending with Black pushing on the other wing.
    let mirrored = Position::parse("55/55/55/55/55/55/55/7k2/7p1K/55 b - - - 99 1").unwrap();
    assert_eq!(tables.score(&mirrored, 0), Some(score));

    let mut promotions = vec![];
    for action in p.inspect(false).1 {
        let mut child = p;
        child.play(action);
        let outcome = child.inspect(false).0;
        if child.of(Pawn) != 0 {
            assert_eq!(outcome, Outcome::FiftyMoves, "{action}");
            continue;
        }
        let token = action.to_string();
        match token.as_str() {
            "c9c10q" => {
                assert_eq!(outcome, Outcome::Stalemate);
                assert_eq!(tables.score(&child, 1), Some(0));
            }
            "c9c10r" => {
                assert_eq!(outcome, Outcome::Live);
                assert!(tables.score(&child, 1).unwrap() < -WIN);
            }
            "c9c10b" | "c9c10n" => assert_eq!(outcome, Outcome::InsufficientMaterial),
            _ => panic!("unexpected promotion {action}"),
        }
        promotions.push(token);
    }
    promotions.sort();
    assert_eq!(promotions, ["c9c10b", "c9c10n", "c9c10q", "c9c10r"]);
}

#[test]
fn rook_knight_table_reply_counts_match_legal_evasions() {
    // The retrograde solver needs every legal escape, including captures
    // that leave this table. White owns the rook in both directions.
    for (table, fen) in [
        // Knight pinned on the checking file, or able to interpose from c5.
        (RvN, "k9/55/55/55/55/n9/55/55/55/R4K4 b - - - 0 1"),
        (RvN, "k9/55/55/55/55/2n7/55/55/55/R4K4 b - - - 0 1"),
        // A knight check mates when the rook blocks b1; from c1 it can take c2.
        (NvR, "55/55/55/55/55/55/55/1k8/2n7/KR8 w - - - 0 1"),
        (NvR, "55/55/55/55/55/55/55/1k8/2n7/K1R7 w - - - 0 1"),
    ] {
        let p = Position::parse(fen).unwrap();
        let state = State {
            a: first(p.of(Rook)),
            k: p.king(White),
            b: first(p.of(Knight)),
            d: p.king(Black),
            attack: p.turn == White,
        };
        let mut moves = vec![];
        p.moves(&mut moves);
        assert_eq!(
            state.replies(table) as usize,
            moves.len(),
            "{fen}: {moves:?}"
        );
    }
}

#[test]
fn resumed_rook_table_preserves_mate_distance_until_the_clock_limit() {
    let mut store = Store::default();
    let mut p = Position::parse("55/55/4r3k1/55/55/55/5K4/55/55/55 w - - - 64 124").unwrap();
    assert!(!store.advance(R).unwrap());
    assert_eq!(store.tables.score(&p, 0), None);
    while !store.advance(R).unwrap() {}
    // Follow perfect play in both directions. Each side's best legal
    // successor must preserve the original mate distance, right to the limit.
    let tables = &store.tables;
    for ply in 0..36 {
        let expected = (36 - MATE) * p.turn.sign();
        assert_eq!(tables.score(&p, ply), Some(expected), "{}", p.fen());
        let mut late = p;
        late.half += 1;
        assert_eq!(tables.score(&late, ply), Some(0), "{}", late.fen());

        let (score, best) = p
            .inspect(false)
            .1
            .into_iter()
            .map(|a| {
                let mut q = p;
                q.play(a);
                (-tables.score(&q, ply + 1).unwrap(), q)
            })
            .max_by_key(|&(score, _)| score)
            .unwrap();
        assert_eq!(score, expected, "{}", p.fen());
        p = best;
    }
    assert_eq!(p.half, 100);
    assert_eq!(p.inspect(false).0, crate::board::Outcome::Mate);
}
