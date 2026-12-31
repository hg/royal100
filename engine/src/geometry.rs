pub use Colour::*;
pub use Kind::*;
use std::fmt;
use std::ops::Not;

#[cfg(all(target_arch = "x86_64", target_feature = "bmi2"))]
mod sliders;

pub type Bits = u128;
pub const ALL: Bits = (1 << 100) - 1;
pub const FILE_A: Bits = ALL / 1023;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Colour {
    White,
    Black,
}
impl Not for Colour {
    type Output = Self;
    fn not(self) -> Self {
        if self == White { Black } else { White }
    }
}
impl Colour {
    pub fn name(self) -> &'static str {
        if self == White { "white" } else { "black" }
    }
    pub const fn sign(self) -> i32 {
        match self {
            White => 1,
            Black => -1,
        }
    }
    pub fn home(self) -> u8 {
        self as u8 * 90
    }
    pub const fn relative(self, rank: u8) -> u8 {
        match self {
            White => rank,
            Black => 9 - rank,
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
#[repr(u8)]
pub enum Kind {
    #[default]
    Empty,
    Pawn,
    Knight,
    Bishop,
    Rook,
    Princess,
    Queen,
    Prince,
    King,
}
pub const PIECES: [Kind; 8] = [Pawn, Knight, Bishop, Rook, Princess, Queen, Prince, King];
impl Kind {
    pub fn letter(self, c: Colour) -> char {
        let ch = b" PNBRSQTK"[self as usize] as char;
        if c == White {
            ch
        } else {
            ch.to_ascii_lowercase()
        }
    }
    // Static storage keeps the native search from copying the whole
    // array to the stack for a runtime piece lookup.
    pub const fn value(self) -> i32 {
        static VALUES: [i32; 9] = [0, 124, 781, 825, 1276, 2500, 2538, 5000, 3000];
        VALUES[self as usize]
    }
    pub const fn end_value(self) -> i32 {
        static VALUES: [i32; 9] = [0, 206, 854, 915, 1380, 2500, 2682, 5000, 3000];
        VALUES[self as usize]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
pub struct Sq(pub u8);
impl fmt::Display for Sq {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}{}", (b'a' + self.file()) as char, self.rank() + 1)
    }
}
impl Sq {
    pub const fn i(self) -> usize {
        self.0 as usize
    }
    pub const fn bit(self) -> Bits {
        SQUARE_BITS[self.i()]
    }
    pub const fn file(self) -> u8 {
        self.0 % 10
    }
    pub const fn rank(self) -> u8 {
        self.0 / 10
    }
    pub fn parity(self) -> u8 {
        (self.file() + self.rank()) & 1
    }
    pub fn dist(self, b: Sq) -> u8 {
        self.file()
            .abs_diff(b.file())
            .max(self.rank().abs_diff(b.rank()))
    }
    pub fn push(self, c: Colour) -> Self {
        Sq((self.0 as i32 + 10 * c.sign()) as u8)
    }
    pub const fn king(self) -> Bits {
        ATTACKS[self.i()].king
    }
    pub fn knight(self) -> Bits {
        ATTACKS[self.i()].knight
    }
    pub fn pawn(self, c: Colour) -> Bits {
        ATTACKS[self.i()].pawn[c as usize]
    }
    pub fn lines(self, diagonal: bool) -> Bits {
        ATTACKS[self.i()].lines[diagonal as usize]
    }
    pub fn royal(self) -> Bits {
        ATTACKS[self.i()].royal
    }
    pub fn walls(self) -> &'static [(Bits, Bits); 8] {
        &ATTACKS[self.i()].walls
    }
    pub fn between(self, b: Sq) -> Bits {
        let (low, high) = if self < b { (self, b) } else { (b, self) };
        let ray = if low.file() == high.file() {
            0
        } else if low.rank() == high.rank() {
            1
        } else if low.file() < high.file() {
            4
        } else {
            5
        };
        ray_from(low, ray) & ray_from(high, ray + 2)
    }
    #[inline(always)]
    const fn ray(self, d: usize, occ: Bits) -> Bits {
        let line = ray_from(self, d);
        let blockers = occ & line;
        // Include the first blocker. With no blocker either mask is all ones.
        let mask = if d & 2 == 0 {
            blockers ^ blockers.wrapping_sub(1)
        } else {
            THROUGH_MSB[blockers.leading_zeros() as usize]
        };
        line & mask
    }
    #[cfg(not(all(target_arch = "x86_64", target_feature = "bmi2")))]
    #[inline(always)]
    fn axis(self, axis: usize, occ: Bits) -> Bits {
        let d = [0, 1, 4, 5][axis];
        self.ray(d, occ) | self.ray(d + 2, occ)
    }
    #[inline]
    pub fn rook(self, occ: Bits) -> Bits {
        self.axis(0, occ) | self.axis(1, occ)
    }
    #[inline]
    pub fn bishop(self, occ: Bits) -> Bits {
        self.axis(2, occ) | self.axis(3, occ)
    }
    #[inline(always)]
    pub fn attacks(self, k: Kind, occ: Bits) -> Bits {
        match k {
            Knight => self.knight(),
            King => self.king(),
            Rook => self.rook(occ),
            Bishop => self.bishop(occ),
            Queen => self.rook(occ) | self.bishop(occ),
            Prince | Princess => {
                // Pack the open neighbours into three rows of three bits.
                // Off-board squares cannot open a path along an edge.
                let open = ((self.king() & !occ) << 11 >> self.0) as usize;
                let index = (open | open >> 7 | open >> 14) & 511;
                (ROYAL_ATTACKS[index] as Bits) << self.0 >> 22 & self.royal()
            }
            _ => 0,
        }
    }
}
pub fn first(b: Bits) -> Sq {
    debug_assert_ne!(b, 0);
    Sq(b.trailing_zeros() as u8)
}
pub fn last(b: Bits) -> Sq {
    debug_assert_ne!(b, 0);
    Sq(127 - b.leading_zeros() as u8)
}
pub fn squares(b: Bits) -> impl Iterator<Item = Sq> {
    let mut low = b as u64;
    let mut high = (b >> 64) as u64;
    std::iter::from_fn(move || {
        if low != 0 {
            let square = low.trailing_zeros() as u8;
            low &= low - 1;
            Some(Sq(square))
        } else if high != 0 {
            let square = 64 + high.trailing_zeros() as u8;
            high &= high - 1;
            Some(Sq(square))
        } else {
            None
        }
    })
}
// Avoid a variable 128-bit shift for each square in a move.
static SQUARE_BITS: [Bits; 100] = {
    let mut bits = [0; 100];
    let mut i = 0;
    while i < bits.len() {
        bits[i] = 1 << i;
        i += 1;
    }
    bits
};

#[derive(Clone, Copy)]
struct Attacks {
    king: Bits,
    knight: Bits,
    pawn: [Bits; 2],
    lines: [Bits; 2],
    royal: Bits,
    walls: [(Bits, Bits); 8],
}
const fn target(x: i32, y: i32) -> Bits {
    if x >= 0 && x < 10 && y >= 0 && y < 10 {
        1 << (10 * y + x)
    } else {
        0
    }
}
const DIRECTIONS: [(i32, i32); 8] = [
    (0, 1),
    (1, 0),
    (0, -1),
    (-1, 0),
    (1, 1),
    (-1, 1),
    (-1, -1),
    (1, -1),
];

#[inline(always)]
const fn ray_from(s: Sq, d: usize) -> Bits {
    RAYS[s.i()][d]
}

// Prefix of ones through the most significant occupied square. Index
// 128 is the empty-ray case.
static THROUGH_MSB: [Bits; 129] = {
    let mut first = [!0; 129];
    let mut i = 0;
    while i < 128 {
        first[i] = !0 << (127 - i);
        i += 1;
    }
    first
};

static RAYS: [[Bits; 8]; 100] = {
    let mut table = [[0; 8]; 100];
    let mut d = 0;
    while d < 8 {
        let (dx, dy) = DIRECTIONS[d];
        let mut i = 0;
        while i < 100 {
            let (x, y) = (i as i32 % 10, i as i32 / 10);
            let ray = &mut table[i][d];
            let mut step = 1;
            while step < 10 {
                *ray |= target(x + step * dx, y + step * dy);
                step += 1;
            }
            i += 1;
        }
        d += 1;
    }
    table
};

static ATTACKS: [Attacks; 100] = {
    let mut table = [Attacks {
        king: 0,
        knight: 0,
        pawn: [0; 2],
        lines: [0; 2],
        royal: 0,
        walls: [(0, 0); 8],
    }; 100];
    let mut i = 0;
    while i < 100 {
        let (x, y) = (i as i32 % 10, i as i32 / 10);
        let a = &mut table[i];
        a.pawn = [
            target(x - 1, y + 1) | target(x + 1, y + 1),
            target(x - 1, y - 1) | target(x + 1, y - 1),
        ];
        let mut d = 0;
        while d < 8 {
            let (dx, dy) = DIRECTIONS[d];
            let (nx, ny) = [
                (1, 2),
                (2, 1),
                (-1, 2),
                (-2, 1),
                (1, -2),
                (2, -1),
                (-1, -2),
                (-2, -1),
            ][d];
            a.knight |= target(x + nx, y + ny);
            let mut through = target(x + dx, y + dy);
            a.king |= through;
            if d < 4 {
                through |= target(x + dx + dy, y + dy + dx) | target(x + dx - dy, y + dy - dx)
            }
            let dest = target(x + 2 * dx, y + 2 * dy);
            a.walls[d] = (through, dest);
            a.royal |= dest;
            a.lines[d / 4] |= RAYS[i][d];
            d += 1;
        }
        a.royal |= a.king;
        i += 1;
    }
    table
};

// Centre the pattern on c3 (square 22), so every two-step destination
// fits in a single word. Translate back and clip to the board on lookup.
static ROYAL_ATTACKS: [u64; 512] = {
    let mut table = [0; 512];
    let centre = &ATTACKS[22];
    let mut i = 0;
    while i < table.len() {
        let bits = i as Bits;
        let open = (bits & 0b000_000_111) << 11
            | (bits & 0b000_111_000) << 18
            | (bits & 0b111_000_000) << 25;
        let mut mask = centre.king;
        let mut d = 0;
        while d < 8 {
            let (path, to) = centre.walls[d];
            if path & open != 0 {
                mask |= to;
            }
            d += 1;
        }
        table[i] = mask as u64;
        i += 1;
    }
    table
};

#[test]
fn royal_attacks_match_every_neighbourhood() {
    for s in squares(ALL) {
        let mut occ = s.king();
        loop {
            let mut expected = s.king();
            for &(path, to) in s.walls() {
                if path & !occ != 0 {
                    expected |= to;
                }
            }
            assert_eq!(s.attacks(Prince, occ), expected, "{s} {occ:x}");
            if occ == 0 {
                break;
            }
            occ = (occ - 1) & s.king();
        }
    }
}

#[test]
fn slider_attacks_match_rays_for_every_line_occupancy() {
    for s in squares(ALL) {
        for (axis, d) in [0, 1, 4, 5].into_iter().enumerate() {
            let line = ray_from(s, d) | ray_from(s, d + 2);
            let mut subset = line;
            loop {
                let expected = s.ray(d, subset) | s.ray(d + 2, subset);
                for occ in [subset, subset | (ALL ^ line)] {
                    assert_eq!(s.axis(axis, occ), expected, "{s} {axis} {occ:x}");
                }
                if subset == 0 {
                    break;
                }
                subset = (subset - 1) & line;
            }
        }
    }
}

#[test]
fn slider_rays_stop_at_first_blocker() {
    for s in squares(ALL) {
        for (d, (dx, dy)) in DIRECTIONS.into_iter().enumerate() {
            let (x, y) = (s.file() as i32, s.rank() as i32);
            let mut expected = 0;
            for step in 1..10 {
                let blocker = target(x + step * dx, y + step * dy);
                if blocker == 0 {
                    break;
                }
                expected |= blocker;
                assert_eq!(s.ray(d, ALL & !expected | blocker), expected);
            }
            assert_eq!(s.ray(d, 0), expected);
        }
    }
}

#[test]
fn boundaries_and_reverse_paths() {
    assert_eq!(Sq(9).king().count_ones(), 3);
    assert_eq!(Sq(90).knight().count_ones(), 2);
    assert_eq!(Sq(9).parity(), Sq(10).parity());
    for s in squares(ALL) {
        for &(path, dest) in s.walls() {
            if dest == 0 {
                continue;
            }
            for occ in [0, path, path & (path - 1)] {
                let expected = path & !occ != 0;
                assert_eq!(s.attacks(Princess, occ) & dest != 0, expected);
                assert_eq!(first(dest).attacks(Prince, occ) & s.bit() != 0, expected);
            }
        }
    }
}
