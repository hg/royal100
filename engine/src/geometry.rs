pub use Colour::*;
pub use Kind::*;
use std::fmt;
use std::ops::Not;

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
    pub const fn value(self) -> i32 {
        [0, 124, 781, 825, 1276, 2500, 2538, 5000, 3000][self as usize]
    }
    pub const fn end_value(self) -> i32 {
        [0, 206, 854, 915, 1380, 2500, 2682, 5000, 3000][self as usize]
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
    pub fn king(self) -> Bits {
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
    fn ray(self, d: usize, occ: Bits) -> Bits {
        let line = ray_from(self, d);
        let blockers = line & occ;
        let first = if d & 2 == 0 {
            blockers.trailing_zeros()
        } else {
            blockers.leading_zeros()
        };
        line ^ RAYS[d][first as usize]
    }
    #[inline]
    pub fn rook(self, occ: Bits) -> Bits {
        self.ray(0, occ) | self.ray(1, occ) | self.ray(2, occ) | self.ray(3, occ)
    }
    #[inline]
    pub fn bishop(self, occ: Bits) -> Bits {
        self.ray(4, occ) | self.ray(5, occ) | self.ray(6, occ) | self.ray(7, occ)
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
                let mut mask = self.king();
                for &(path, to) in self.walls() {
                    if path & !occ != 0 {
                        mask |= to
                    }
                }
                mask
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

const fn ray_index(s: Sq, d: usize) -> usize {
    if d & 2 == 0 { s.i() } else { 127 - s.i() }
}

#[inline(always)]
fn ray_from(s: Sq, d: usize) -> Bits {
    RAYS[d][ray_index(s, d)]
}

// Index the blocker lookup directly by trailing/leading zero count. An
// empty ray intersection yields 128, whose entry leaves the ray intact.
static RAYS: [[Bits; 129]; 8] = {
    let mut table = [[0; 129]; 8];
    let mut d = 0;
    while d < 8 {
        let (dx, dy) = DIRECTIONS[d];
        let mut i = 0;
        while i < 100 {
            let (x, y) = (i % 10, i / 10);
            let ray = &mut table[d][ray_index(Sq(i as u8), d)];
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
            a.lines[d / 4] |= RAYS[d][ray_index(Sq(i as u8), d)];
            d += 1;
        }
        a.royal |= a.king;
        i += 1;
    }
    table
};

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
