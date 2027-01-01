use crate::geometry::*;
use crate::psqt;
use std::fmt::{self, Write};

#[cfg(test)]
mod tests;

pub const START: &str =
    "rnbskqtbnr/pppppppppp/55/55/55/55/55/55/PPPPPPPPPP/RNBSKQTBNR w KQkq Ss - 0 1";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Special {
    Normal,
    Promote(Kind),
    Castle,
    EnPassant,
}
pub use Special::*;
// Keep the two square bytes together when copying moves into and out of lists.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(C)]
pub struct Move {
    pub from: Sq,
    pub to: Sq,
    pub special: Special,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Play(Move),
    Accept,
    Decline,
}
pub use Action::*;
impl Move {
    pub fn new(from: Sq, to: Sq) -> Self {
        Self {
            from,
            to,
            special: Normal,
        }
    }
    pub fn legacy(self) -> String {
        if self.special == Castle {
            format!("{}{}", self.from, castle_squares(self.from, self.to).0)
        } else {
            Play(self).to_string()
        }
    }
}
pub(crate) fn castle_squares(king: Sq, rook: Sq) -> (Sq, Sq) {
    let base = king.rank() * 10;
    if rook > king {
        (Sq(base + 7), Sq(base + 6))
    } else {
        (Sq(base + 2), Sq(base + 3))
    }
}
impl fmt::Display for Action {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Accept => f.write_str("accept"),
            Decline => f.write_str("decline"),
            Play(m) => {
                write!(f, "{}{}", m.from, m.to)?;
                if let Promote(k) = m.special {
                    f.write_char(k.letter(Black))?
                }
                Ok(())
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Live,
    Mate,
    Stalemate,
    FiftyMoves,
    InsufficientMaterial,
}

#[derive(Clone, Copy)]
pub(crate) struct KingThreats {
    checkers: Bits,
    mandatory: bool,
}
impl KingThreats {
    pub(crate) fn requires_reply(self) -> bool {
        self.checkers != 0 || self.mandatory
    }
}

#[derive(Clone, Copy, PartialEq)]
enum MoveSet {
    All,
    Tactical,
    Quiet,
}

// Each predecessor is an owned value. Updating a child only touches changed
// squares; undo drops the child, including any derived state and special rights.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Position {
    board: [Kind; 100],
    pieces: [Bits; 9],
    colours: [Bits; 2],
    kings: [Sq; 2],
    pub turn: Colour,
    pub castle: [[Option<Sq>; 2]; 2],
    rights: [bool; 2],
    ep: Option<Move>,
    pub pending: bool,
    pub half: u32,
    pub full: u32,
    board_key: u64,
    pub pawn_key: u64,
    pub psq: [i32; 2],
    pub non_pawn: [i32; 2],
}
const fn mix(mut x: u64) -> u64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
    x ^ (x >> 31)
}
static NO_CASTLE_OR_EP: [u64; 16] = {
    let mut keys = [0; 16];
    let mut i = 0;
    while i < keys.len() {
        keys[i] = mix(i as u64 * 11_u64.pow(4));
        i += 1;
    }
    keys
};

#[derive(Clone, Copy)]
struct PieceSquare {
    hash: u64,
    mg: i32,
    eg: i32,
}

static PIECE_SQUARES: [[[PieceSquare; 100]; 9]; 2] = {
    let mut table = [[[PieceSquare {
        hash: 0,
        mg: 0,
        eg: 0,
    }; 100]; 9]; 2];
    let mut colour = 0;
    while colour < 2 {
        let c = [White, Black][colour];
        let mut piece = 0;
        while piece < PIECES.len() {
            let k = PIECES[piece];
            let mut index = 0;
            while index < 100 {
                let s = Sq(index as u8);
                let rank = c.relative(s.rank()) as usize;
                let file = s.file() as usize;
                let (mg, eg) = if piece == 0 {
                    psqt::PAWNS[10 * rank + file]
                } else {
                    let edge = if file < 5 { file } else { 9 - file };
                    psqt::BONUS[piece - 1][5 * rank + edge]
                };
                // Reserve the high bit for piece-square inputs. Position
                // flags also use small integers, and equal keys XOR away.
                let id = (colour * 10 + k as usize) * 100 + index;
                table[colour][k as usize][index] = PieceSquare {
                    hash: mix((1 << 63) | id as u64),
                    mg: c.sign() * (k.value() + mg),
                    eg: c.sign() * (k.end_value() + eg),
                };
                index += 1;
            }
            piece += 1;
        }
        colour += 1;
    }
    table
};

impl Position {
    pub fn all(&self) -> Bits {
        self.colours[0] | self.colours[1]
    }
    pub fn side(&self, c: Colour) -> Bits {
        self.colours[c as usize]
    }
    pub fn of(&self, k: Kind) -> Bits {
        self.pieces[k as usize]
    }
    pub fn get(&self, c: Colour, k: Kind) -> Bits {
        self.side(c) & self.of(k)
    }
    pub fn at(&self, s: Sq) -> Kind {
        self.board[s.i()]
    }
    pub fn colour(&self, s: Sq) -> Colour {
        if self.side(Black) & s.bit() != 0 {
            Black
        } else {
            White
        }
    }
    pub fn king(&self, c: Colour) -> Sq {
        self.kings[c as usize]
    }
    pub fn can_castle(&self) -> bool {
        self.castle != [[None; 2]; 2]
    }
    pub fn key(&self) -> u64 {
        let mut flags = self.turn as u64
            | (self.pending as u64) << 1
            | (self.rights[0] as u64) << 2
            | (self.rights[1] as u64) << 3;
        if !self.can_castle() && self.ep.is_none() {
            return self.board_key ^ NO_CASTLE_OR_EP[flags as usize];
        }
        for sq in self.castle.iter().flatten() {
            flags = flags * 11 + sq.map_or(0, |s| s.file() + 1) as u64
        }
        if let Some(m) = self.ep {
            flags |= (1 + m.from.0 as u64 * 100 + m.to.0 as u64) << 20
        }
        self.board_key ^ mix(flags)
    }
    fn toggle(&mut self, s: Sq, c: Colour, k: Kind, add: bool) {
        debug_assert_ne!(k, Empty);
        let sign = if add { 1 } else { -1 };
        self.board[s.i()] = if add { k } else { Empty };
        self.colours[c as usize] ^= s.bit();
        self.pieces[k as usize] ^= s.bit();
        let PieceSquare { hash, mg, eg } = PIECE_SQUARES[c as usize][k as usize][s.i()];
        self.board_key ^= hash;
        if k == Pawn {
            self.pawn_key ^= hash;
        } else if k == King {
            if add {
                self.kings[c as usize] = s;
            }
        } else {
            self.non_pawn[c as usize] += sign * k.value()
        }
        self.psq[0] += sign * mg;
        self.psq[1] += sign * eg;
    }
    fn relocate(&mut self, m: Move, c: Colour, k: Kind) {
        let squares = m.from.bit() | m.to.bit();
        self.board[m.from.i()] = Empty;
        self.board[m.to.i()] = k;
        self.colours[c as usize] ^= squares;
        self.pieces[k as usize] ^= squares;
        let entries = &PIECE_SQUARES[c as usize][k as usize];
        let (from, to) = (entries[m.from.i()], entries[m.to.i()]);
        let hash = from.hash ^ to.hash;
        self.board_key ^= hash;
        if k == Pawn {
            self.pawn_key ^= hash;
        } else if k == King {
            self.kings[c as usize] = m.to;
        }
        self.psq[0] += to.mg - from.mg;
        self.psq[1] += to.eg - from.eg;
    }
    pub fn parse(text: &str) -> Option<Self> {
        if text.len() > 160 || !text.is_ascii() {
            return None;
        }
        let mut fields = text.split(' ');
        let board = fields.next()?;
        let turn = match fields.next()? {
            "w" => White,
            "b" => Black,
            _ => return None,
        };
        let castle = fields.next()?;
        let rights = match fields.next()? {
            "-" => [false, false],
            "S" => [true, false],
            "s" => [false, true],
            "Ss" => [true, true],
            _ => return None,
        };
        let ep = fields.next()?;
        let count = |s: &str| {
            if s.len() <= 8 && s.bytes().all(|b| b.is_ascii_digit()) {
                s.parse::<u32>().ok()
            } else {
                None
            }
        };
        let half = count(fields.next()?)?;
        let full = count(fields.next()?)?;
        if full == 0 || fields.next().is_some() || castle.is_empty() {
            return None;
        }
        let mut p = Self {
            board: [Empty; 100],
            pieces: [0; 9],
            colours: [0; 2],
            kings: [Sq(0); 2],
            turn,
            castle: [[None; 2]; 2],
            rights,
            ep: None,
            pending: false,
            half,
            full,
            board_key: 0,
            pawn_key: 0,
            psq: [0; 2],
            non_pawn: [0; 2],
        };
        let mut ranks = board.rsplit('/');
        for r in 0..10 {
            let mut f = 0;
            for ch in ranks.next()?.chars() {
                if f >= 10 {
                    return None;
                }
                if ('1'..='9').contains(&ch) {
                    f += ch as u8 - b'0';
                    continue;
                }
                let c = if ch.is_uppercase() { White } else { Black };
                let k = PIECES.into_iter().find(|k| k.letter(c) == ch)?;
                if k == Pawn && (r == 0 || r == 9) {
                    return None;
                }
                p.toggle(Sq(10 * r + f), c, k, true);
                f += 1;
            }
            if f != 10 {
                return None;
            }
        }
        if ranks.next().is_some() {
            return None;
        }
        for c in [White, Black] {
            let n = |k| p.get(c, k).count_ones();
            let promotions = [Knight, Rook, Bishop, Queen]
                .into_iter()
                .map(|k| n(k).saturating_sub(if k == Queen { 1 } else { 2 }))
                .sum::<u32>();
            if p.side(c).count_ones() > 20
                || n(King) != 1
                || n(Prince) > 1
                || n(Princess) > 1
                || (rights[c as usize] && n(Princess) == 0)
                || promotions + n(Pawn) > 10
            {
                return None;
            }
        }
        if castle != "-" {
            for tag in castle.bytes() {
                let c = if tag.is_ascii_lowercase() {
                    Black
                } else {
                    White
                };
                let king = p.king(c);
                let rooks = p.get(c, Rook) & (1023 << c.home());
                if rooks == 0 || king.rank() * 10 != c.home() {
                    return None;
                }
                let rook = match tag.to_ascii_uppercase() {
                    b'K' if last(rooks) > king => last(rooks),
                    b'Q' if first(rooks) < king => first(rooks),
                    t @ b'A'..=b'J' => Sq(c.home() + (t - b'A')),
                    _ => return None,
                };
                if rook.bit() & rooks == 0
                    || p.castle[c as usize][usize::from(rook < king)]
                        .replace(rook)
                        .is_some()
                {
                    return None;
                }
            }
        }
        if ep != "-" {
            let &[f, r, g, t] = ep.as_bytes() else {
                return None;
            };
            if f != g
                || !(b'a'..=b'j').contains(&f)
                || !(b'1'..=b'9').contains(&r)
                || !(b'1'..=b'9').contains(&t)
            {
                return None;
            }
            let side = !turn;
            if !matches!(
                (side.relative(r - b'1'), side.relative(t - b'1')),
                (1, 3 | 4) | (2, 4)
            ) {
                return None;
            }
            let from = Sq((r - b'1') * 10 + (f - b'a'));
            let to = Sq((t - b'1') * 10 + (f - b'a'));
            if p.get(side, Pawn) & to.bit() == 0 || p.all() & (from.bit() | from.between(to)) != 0 {
                return None;
            }
            p.set_ep(Move::new(from, to));
        }
        Some(p)
    }
    pub fn fen(&self) -> String {
        let mut result = String::with_capacity(100);
        for rank in (0..10).rev() {
            if rank != 9 {
                result.push('/')
            }
            let mut blanks = 0;
            for f in 0..10 {
                let s = Sq(rank * 10 + f);
                let k = self.at(s);
                if k == Empty {
                    blanks += 1;
                    continue;
                }
                if blanks > 0 {
                    result.push((b'0' + blanks) as char);
                    blanks = 0
                }
                result.push(k.letter(self.colour(s)));
            }
            if blanks == 10 {
                result.push_str("55")
            } else if blanks > 0 {
                result.push((b'0' + blanks) as char)
            }
        }
        result.push_str(if self.turn == White { " w " } else { " b " });
        if !self.can_castle() {
            result.push('-')
        }
        for c in [White, Black] {
            let rooks = self.get(c, Rook) & (1023 << c.home());
            for (i, &rook) in self.castle[c as usize].iter().enumerate() {
                if let Some(r) = rook {
                    let tag = if i == 0 && last(rooks) == r {
                        'K'
                    } else if i == 1 && first(rooks) == r {
                        'Q'
                    } else {
                        (b'A' + r.file()) as char
                    };
                    result.push(if c == White {
                        tag
                    } else {
                        tag.to_ascii_lowercase()
                    })
                }
            }
        }
        result.push(' ');
        if self.rights == [false, false] {
            result.push('-')
        }
        for c in [White, Black] {
            if self.rights[c as usize] {
                result.push(Princess.letter(c))
            }
        }
        write!(
            result,
            " {} {} {}",
            self.ep.map_or_else(|| "-".into(), |m| Play(m).to_string()),
            self.half,
            self.full
        )
        .unwrap();
        result
    }
    pub fn flipped(&self) -> Self {
        let mirror = |s: Sq| Sq(10 * (9 - s.rank()) + s.file());
        let mut other = *self;
        for s in squares(self.all()) {
            other.toggle(s, self.colour(s), self.at(s), false);
        }
        for s in squares(self.all()) {
            other.toggle(mirror(s), !self.colour(s), self.at(s), true);
        }
        other.turn = !self.turn;
        other.rights.reverse();
        other.castle.reverse();
        for rook in other.castle.iter_mut().flatten().flatten() {
            *rook = mirror(*rook)
        }
        other.ep = self.ep.map(|m| Move::new(mirror(m.from), mirror(m.to)));
        other
    }
    fn attackers(&self, s: Sq, c: Colour, occ: Bits) -> Bits {
        let them = self.side(c) & occ;
        let mut hits = (s.pawn(!c) & self.of(Pawn))
            | (s.knight() & self.of(Knight))
            | (s.king() & self.of(King));
        let queens = self.of(Queen);
        let b = them & (self.of(Bishop) | queens);
        let r = them & (self.of(Rook) | queens);
        let royals = them & (self.of(Princess) | self.of(Prince));
        if b & s.lines(true) != 0 {
            hits |= s.bishop(occ) & b
        }
        if r & s.lines(false) != 0 {
            hits |= s.rook(occ) & r
        }
        if royals & s.royal() != 0 {
            hits |= s.attacks(Prince, occ) & royals
        }
        hits & them
    }
    pub fn checking(&self, c: Colour) -> Bits {
        self.attackers(self.king(!c), c, self.all())
    }
    pub fn checkers(&self) -> Bits {
        if self.of(Prince).count_ones() > 1 {
            0
        } else {
            self.checking(!self.turn)
        }
    }
    pub(crate) fn king_threats(&self, checkers: Bits) -> KingThreats {
        KingThreats {
            checkers,
            mandatory: self.checking(self.turn) != 0,
        }
    }
    pub fn pins(&self, c: Colour) -> Bits {
        if self.get(c, Prince) != 0 {
            return 0;
        }
        let king = self.king(c);
        let snipers = self.side(!c)
            & ((king.lines(true) & (self.of(Bishop) | self.of(Queen)))
                | (king.lines(false) & (self.of(Rook) | self.of(Queen))));
        let mut pins = 0;
        for s in squares(snipers) {
            let between = s.between(king) & self.all() & !snipers;
            if between.is_power_of_two() {
                pins |= between
            }
        }
        let royals = king.royal() & self.side(!c) & (self.of(Prince) | self.of(Princess));
        if royals != 0 {
            for &(wall, dest) in king.walls() {
                if dest & royals != 0 && wall & !self.all() == 0 {
                    pins |= wall
                }
            }
        }
        pins
    }
    pub fn see(&self, m: Move, threshold: i32) -> bool {
        if m.special != Normal {
            return threshold <= 0;
        }
        let mut swap = self.at(m.to).value() - threshold;
        if swap < 0 {
            return false;
        }
        swap = self.at(m.from).value() - swap;
        let mut occ = self.all() & !m.from.bit() & !m.to.bit();
        let mut c = self.colour(m.from);
        let mut wins = true;
        loop {
            c = !c;
            let mut candidates = if swap < i32::from(wins) {
                // Taking the piece alone cannot cross the threshold. A
                // promotion may still do so, provided the pawn can move.
                if c.relative(m.to.rank()) != 9
                    || swap + Queen.value() - Pawn.value() < i32::from(wins)
                {
                    break;
                }
                m.to.pawn(!c) & self.get(c, Pawn) & occ
            } else {
                self.attackers(m.to, c, occ)
            };
            if candidates == 0 {
                break;
            }
            // Pins change during the exchange. The recapturing piece can
            // still shield its king on the target, whose old occupant is gone.
            if self.get(c, Prince) & occ == 0 {
                let king = self.king(c);
                let target = m.to.bit();
                for from in squares(candidates & !king.bit()) {
                    let after = (occ ^ from.bit()) | target;
                    if self.attackers(king, !c, after) & !target != 0 {
                        candidates &= !from.bit();
                    }
                }
            }
            if candidates == 0 {
                break;
            }
            wins = !wins;
            // Only a king ends the exchange on a defended square.
            let Some(k) = [Pawn, Knight, Bishop, Rook, Princess, Queen, Prince]
                .into_iter()
                .find(|&k| self.of(k) & candidates != 0)
            else {
                return wins ^ (self.attackers(m.to, !c, occ) != 0);
            };
            // If a promoted queen is taken, its extra value cancels
            // the promotion gain. The next swap still costs one pawn.
            swap = k.value() - swap;
            occ ^= first(candidates & self.of(k)).bit();
        }
        wins
    }
    fn ep_moves(&self, push: Move, mut emit: impl FnMut(Move) -> bool) -> bool {
        let us = self.turn;
        for to in squares(push.from.between(push.to)) {
            for from in squares(self.get(us, Pawn) & to.pawn(!us)) {
                let occ = (self.all() ^ push.to.bit() ^ from.bit()) | to.bit();
                if self.attackers(self.king(us), !us, occ) == 0
                    && emit(Move {
                        from,
                        to,
                        special: EnPassant,
                    })
                {
                    return true;
                }
            }
        }
        false
    }
    fn set_ep(&mut self, push: Move) {
        if self.ep_moves(push, |_| true)
            && self.checking(self.turn) == 0
            && self.checking(!self.turn).count_ones() < 2
        {
            self.ep = Some(push)
        }
    }
    // Keep each distance separate so move generation can recover the origin.
    pub(crate) fn pawn_pushes(&self, c: Colour, pawns: Bits) -> [Bits; 3] {
        let empty = !self.all();
        let step = |b: Bits| (if c == White { b << 10 } else { b >> 10 }) & empty;
        let third = 1023 << (10 * c.relative(2));
        let fourth = 1023 << (10 * c.relative(3));
        let one = step(pawns);
        let two = step(one & (third | fourth));
        let three = step(two & fourth);
        [one, two, three]
    }
    fn visit(
        &self,
        threats: KingThreats,
        set: MoveSet,
        mut emit: impl FnMut(Move, bool) -> bool,
    ) -> bool {
        if self.pending {
            return false;
        }
        let us = self.turn;
        let king = self.king(us);
        let enemy = self.king(!us);
        let occ = self.all();
        let prince = self.get(us, Prince) != 0;
        let KingThreats {
            checkers: checks,
            mandatory,
        } = threats;
        let mut target = ALL & !self.side(us);
        if mandatory {
            target &= enemy.bit()
        }
        if self.get(!us, Prince) == 0 {
            target &= !enemy.bit()
        }
        let mut evasion = target;
        let destinations = match set {
            MoveSet::Tactical => self.side(!us),
            MoveSet::Quiet => !occ,
            MoveSet::All => ALL,
        };
        target &= destinations;
        // A slider and one or both royals can all check through the same
        // opening. A non-king reply has to answer every checker at once.
        for s in squares(checks) {
            let mut block = s.bit();
            let checker = self.at(s);
            // Taking the king changes the checking prince into a king.
            // Check its new reach in visit_checked, after the capture.
            if mandatory && checker == Prince {
                continue;
            }
            match checker {
                Queen | Bishop | Rook => block |= king.between(s),
                Princess | Prince => {
                    for &(wall, dest) in king.walls() {
                        if dest == s.bit() && (wall & !occ).is_power_of_two() {
                            block |= wall & !occ
                        }
                    }
                }
                _ => {}
            }
            evasion &= block;
            // A king cannot step along a checking ray, even in a succession position.
            if !matches!(checker, Pawn | Knight) {
                let diagonal = king.file() != s.file() && king.rank() != s.rank();
                let mut line = king.lines(diagonal) & s.lines(diagonal);
                if matches!(checker, Prince | Princess) {
                    line &= s.royal()
                }
                target &= !(line & !checks);
            }
        }
        let pins = if prince { 0 } else { self.pins(us) };
        let mut try_move = |m: Move, verify: Bits| {
            if verify & m.to.bit() == 0 {
                emit(m, true)
            } else {
                self.visit_checked(m, pins, checks, &mut emit)
            }
        };
        // With a prince, only direct checks need the king safety test.
        // Without one, an unpinned piece can still trigger coronation.
        // Kings and promotions always take the full path.
        let verify = |k: Kind, from: Bits| {
            if prince {
                match k {
                    Pawn => enemy.pawn(!us),
                    Knight => enemy.knight(),
                    Bishop => enemy.lines(true),
                    Rook => enemy.lines(false),
                    Queen => enemy.lines(true) | enemy.lines(false),
                    _ => enemy.royal(),
                }
            } else if checks == 0 && pins & from == 0 {
                self.of(Queen)
            } else {
                ALL
            }
        };
        if checks != 0 && squares(king.king() & target).any(|to| try_move(Move::new(king, to), ALL))
        {
            return true;
        }
        if evasion != 0 {
            let pawns = self.get(us, Pawn);
            let promote = pawns & (1023 << (10 * us.relative(8)));
            let ordinary = pawns ^ promote;
            let pawn_checks = verify(Pawn, ordinary);
            let up = |b: Bits| if us == White { b << 10 } else { b >> 10 };
            if set != MoveSet::Tactical && ordinary != 0 {
                for (i, pushes) in self.pawn_pushes(us, ordinary).into_iter().enumerate() {
                    for to in squares(pushes & evasion) {
                        let from = Sq((to.0 as i32 - us.sign() * 10 * (i as i32 + 1)) as u8);
                        if try_move(Move::new(from, to), pawn_checks) {
                            return true;
                        }
                    }
                }
            }
            let captures = |pawns: Bits| {
                let left = (up(pawns) & !FILE_A) >> 1;
                let right = (up(pawns) & !(FILE_A << 9)) << 1;
                if us == White {
                    [(right, 11), (left, 9)]
                } else {
                    [(left, -11), (right, -9)]
                }
            };
            if promote != 0 {
                // Underpromotions belong to the quiet stage even on captures.
                let promotions: &[Kind] = match set {
                    MoveSet::Tactical => &[Queen],
                    MoveSet::Quiet => &[Rook, Bishop, Knight],
                    MoveSet::All => &[Queen, Rook, Bishop, Knight],
                };
                let [right, left] = captures(promote);
                for (targets, step) in [right, left, (up(promote), 10 * us.sign())] {
                    let allowed = if step.abs() == 10 {
                        !occ
                    } else {
                        self.side(!us)
                    };
                    for to in squares(targets & allowed & evasion) {
                        let from = Sq((to.0 as i32 - step) as u8);
                        for &k in promotions {
                            if try_move(
                                Move {
                                    from,
                                    to,
                                    special: Promote(k),
                                },
                                ALL,
                            ) {
                                return true;
                            }
                        }
                    }
                }
            }
            evasion &= destinations;
            for (targets, step) in captures(ordinary) {
                for to in squares(targets & evasion & self.side(!us)) {
                    if try_move(Move::new(Sq((to.0 as i32 - step) as u8), to), pawn_checks) {
                        return true;
                    }
                }
            }
            for k in [Knight, Bishop, Rook, Princess, Prince, Queen] {
                for from in squares(self.get(us, k)) {
                    let verify = verify(k, from.bit());
                    for to in squares(from.attacks(k, occ) & evasion) {
                        if try_move(Move::new(from, to), verify) {
                            return true;
                        }
                    }
                }
            }
        }
        if checks == 0 && squares(king.king() & target).any(|to| try_move(Move::new(king, to), ALL))
        {
            return true;
        }
        if checks == 0 && !mandatory && set != MoveSet::Tactical {
            for &rook in self.castle[us as usize].iter().flatten() {
                let m = Move {
                    from: king,
                    to: rook,
                    special: Castle,
                };
                let (kt, rt) = castle_squares(king, rook);
                let transit = king.between(kt);
                let path = transit | kt.bit() | rook.between(rt) | rt.bit();
                if path & occ & !king.bit() & !rook.bit() == 0
                    && squares(transit).all(|s| self.attackers(s, !us, occ) == 0)
                    && try_move(m, ALL)
                {
                    return true;
                }
            }
        }
        set != MoveSet::Quiet
            && self
                .ep
                .is_some_and(|push| self.ep_moves(push, |m| emit(m, true)))
    }
    // Keep the common non-king path small enough to inline in the move loops.
    #[inline(never)]
    fn visit_checked(
        &self,
        m: Move,
        pins: Bits,
        checks: Bits,
        emit: &mut impl FnMut(Move, bool) -> bool,
    ) -> bool {
        let us = self.turn;
        let king = self.king(us);
        let enemy = self.king(!us);
        let occ = self.all();
        let prince = self.get(us, Prince) != 0;
        let from = m.from;
        let to = m.to;
        if m.special == Castle {
            // In Royal 960 the rook can shield the king's destination, even
            // when the king itself stays put. Move both pieces before testing it.
            let (kt, rt) = castle_squares(from, to);
            let after = (occ ^ from.bit() ^ to.bit()) | kt.bit() | rt.bit();
            return self.attackers(kt, !us, after) == 0 && emit(m, true);
        }
        let k = self.at(from);
        let after = (occ ^ from.bit()) | to.bit();
        let our_king = if k == King { to } else { king };
        // A wall blocker can capture the attacking royal off the king's
        // ray. Use the resulting attacks to check all pins together.
        let pinned = pins & from.bit() != 0;
        let unsafe_check = prince && {
            // A newly promoted slider may attack back through the
            // pawn's origin, including diagonally after a capture.
            let direct = match m.special {
                Promote(piece) => enemy.attacks(piece, after),
                _ if k == Pawn => enemy.pawn(!us),
                _ => enemy.attacks(k, after),
            };
            direct & to.bit() != 0
        };
        // The destination still blocks rays, but a captured piece there
        // can no longer attack our king.
        if unsafe_check || !prince && (k == King || pinned || checks != 0) {
            let mut attacks = self.attackers(our_king, !us, after) & !to.bit();
            if self.at(to) == King {
                // The successor keeps only the prince's adjacent attacks.
                attacks &= !self.of(Prince) | our_king.king();
            }
            if attacks != 0 {
                return emit(m, false);
            }
        }
        if !prince
            && self.at(to) == Queen
            && self.rights[(!us) as usize]
            && our_king.attacks(Queen, after) & self.get(!us, Princess) != 0
        {
            return false;
        }
        emit(m, true)
    }
    pub fn has_moves(&self) -> bool {
        self.has_moves_with(self.king_threats(self.checkers()))
    }
    pub(crate) fn has_moves_with(&self, threats: KingThreats) -> bool {
        // A single pawn push often proves the position is live. Exclude
        // promotions, direct checks with a prince, and possible pins (all
        // royal walls are adjacent to the king).
        if !self.pending && !threats.requires_reply() {
            let us = self.turn;
            let king = self.king(us);
            let mut pawns = self.get(us, Pawn) & !(1023 << (10 * us.relative(8)));
            let mut empty = !self.all();
            if self.get(us, Prince) != 0 {
                empty &= !self.king(!us).pawn(!us);
            } else {
                pawns &= !(king.lines(true) | king.lines(false));
            }
            let pushes = if us == White {
                pawns << 10
            } else {
                pawns >> 10
            };
            if pushes & empty != 0 {
                return true;
            }
        }
        self.visit(threats, MoveSet::All, |_, legal| legal)
    }
    pub fn moves(&self, out: &mut Vec<Action>) {
        self.generate(out, self.king_threats(self.checkers()), false, None)
    }
    pub(crate) fn generate(
        &self,
        out: &mut Vec<Action>,
        threats: KingThreats,
        tactical: bool,
        mut rejected: Option<&mut Vec<Action>>,
    ) {
        out.clear();
        if self.pending {
            out.extend([Accept, Decline]);
            return;
        }
        let set = if tactical {
            MoveSet::Tactical
        } else {
            MoveSet::All
        };
        self.visit(threats, set, |m, legal| {
            if !legal {
                let Some(moves) = &mut rejected else {
                    return false;
                };
                moves.push(Play(m));
            }
            out.push(Play(m));
            false
        });
    }
    // Test a saved quiet without enumerating the other moves. Leave
    // special moves to the list.
    pub(crate) fn quiet_candidate(&self, threats: KingThreats, m: Move) -> Option<bool> {
        debug_assert_eq!(threats.checkers, 0);
        let us = self.turn;
        if m.special != Normal {
            return None;
        }
        if threats.mandatory || self.side(us) & m.from.bit() == 0 || self.at(m.to) != Empty {
            return Some(false);
        }
        let k = self.at(m.from);
        if k == Pawn {
            if us.relative(m.from.rank()) == 8
                || !self.pawn_pushes(us, m.from.bit()).contains(&m.to.bit())
            {
                return Some(false);
            }
        } else if m.from.attacks(k, self.all()) & m.to.bit() == 0 {
            return Some(false);
        }
        Some(self.visit_checked(m, self.pins(us), 0, &mut |_, legal| legal))
    }
    pub(crate) fn quiets(&self, threats: KingThreats, mut emit: impl FnMut(Action, bool)) {
        debug_assert_eq!(threats.checkers, 0);
        self.visit(threats, MoveSet::Quiet, |m, legal| {
            emit(Play(m), legal);
            false
        });
    }
    pub fn outcome(&self, has_moves: bool, legacy: bool) -> Outcome {
        let extra = self.all() & !self.of(King);
        if self.pending {
            Outcome::Live
        } else if !legacy && extra == 0 {
            Outcome::InsufficientMaterial
        } else if !has_moves {
            if self.checkers() != 0 || self.checking(self.turn) != 0 {
                Outcome::Mate
            } else {
                Outcome::Stalemate
            }
        } else if !legacy
            && extra.is_power_of_two()
            && extra & (self.of(Knight) | self.of(Bishop)) != 0
        {
            Outcome::InsufficientMaterial
        } else if self.half >= 100 {
            Outcome::FiftyMoves
        } else {
            Outcome::Live
        }
    }
    pub fn inspect(&self, legacy: bool) -> (Outcome, Vec<Action>) {
        let mut moves = Vec::with_capacity(64);
        self.moves(&mut moves);
        let result = self.outcome(!moves.is_empty(), legacy);
        if result != Outcome::Live {
            moves.clear()
        }
        (result, moves)
    }
    pub fn captured(&self, m: Move) -> Kind {
        match m.special {
            Castle => Empty,
            EnPassant => Pawn,
            _ => self.at(m.to),
        }
    }
    pub fn play(&mut self, a: Action) {
        let us = self.turn;
        let them = !us;
        let Play(m) = a else {
            self.pending = false;
            self.rights[us as usize] = false;
            if a == Accept {
                let s = first(self.get(us, Princess));
                self.toggle(s, us, Princess, false);
                self.toggle(s, us, Queen, true);
            }
            return;
        };
        let k = self.at(m.from);
        let victim = self.captured(m);
        if victim != Empty {
            let square = if m.special == EnPassant {
                self.ep.unwrap().to
            } else {
                m.to
            };
            self.toggle(square, them, victim, false);
            if victim == King {
                let prince = first(self.get(them, Prince));
                self.toggle(prince, them, Prince, false);
                self.toggle(prince, them, King, true);
                self.castle[them as usize] = [None; 2];
            }
            if victim == Princess {
                self.rights[them as usize] = false
            }
        }
        if k == King {
            self.castle[us as usize] = [None; 2]
        }
        for rook in self.castle.iter_mut().flatten() {
            if *rook == Some(m.from) || *rook == Some(m.to) {
                *rook = None
            }
        }
        match m.special {
            Normal | EnPassant => self.relocate(m, us, k),
            Promote(p) => {
                self.toggle(m.from, us, k, false);
                self.toggle(m.to, us, p, true);
            }
            Castle => {
                let (kt, rt) = castle_squares(m.from, m.to);
                self.toggle(m.from, us, King, false);
                self.toggle(m.to, us, Rook, false);
                self.toggle(kt, us, King, true);
                self.toggle(rt, us, Rook, true);
            }
        }
        self.half = if victim != Empty || k == Pawn {
            0
        } else {
            self.half + 1
        };
        self.full += u32::from(us == Black);
        self.turn = them;
        self.pending = victim == Queen && self.rights[them as usize];
        self.ep = None;
        if k == Pawn && m.from.rank().abs_diff(m.to.rank()) >= 2 {
            self.set_ep(m)
        }
    }
    pub fn perft(&self, depth: u32) -> u64 {
        if depth == 0 {
            return 1;
        }
        let mut count = 0;
        let threats = self.king_threats(self.checkers());
        self.visit(threats, MoveSet::All, |m, legal| {
            if !legal {
                return false;
            }
            if depth == 1 {
                count += 1
            } else {
                let mut child = *self;
                child.play(Play(m));
                count += child.perft(depth - 1)
            }
            false
        });
        count
    }
}

#[test]
fn captured_checker_is_replaced_by_a_blocker() {
    let p = Position::parse("4r4k/55/55/55/55/55/55/4r5/3B6/4K5 w - - - 0 1").unwrap();
    let mut moves = vec![];
    p.moves(&mut moves);
    // Bxe3 removes the checking rook and blocks the other rook on e10.
    assert!(moves.contains(&Play(Move::new(Sq(13), Sq(24)))));
}

#[test]
fn search_stages_preserve_move_order_and_rejections() {
    for fen in [
        START,
        "rnbskqtbnr/pppppppppp/55/55/55/55/55/55/PPPPPPPPPP/RNBSKQTBNR b KQkq Ss - 0 1",
        "4k5/55/55/55/55/55/55/55/55/R3K4R w KQ - - 0 1",
        "9k/55/55/55/3pP5/55/55/55/55/K9 w - - d9d6 0 1",
        "9k/55/55/55/55/55/1n8/1PP7/P9/K9 w - - - 0 1",
        "r1b6k/1P8/55/55/55/55/55/55/55/5K4 w - - - 0 1",
        "r8k/55/55/55/55/55/55/55/N9/K9 w - - - 0 1",
        "rt7k/7P2/55/55/55/55/55/3R6/55/KT8 w - - - 0 1",
        "9k/t9/55/55/55/55/55/55/9R/K9 w - - - 0 1",
    ] {
        let p = Position::parse(fen).unwrap();
        let threats = p.king_threats(p.checkers());
        assert_eq!(threats.checkers, 0, "{fen}");
        let collect = |set| {
            let mut moves = Vec::new();
            p.visit(threats, set, |m, legal| {
                moves.push((m, legal));
                false
            });
            moves
        };
        let all = collect(MoveSet::All);
        assert_eq!(p.has_moves_with(threats), all.iter().any(|x| x.1), "{fen}");
        // Check the destination masks against the full legality path.
        // En passant has its own occupancy test in ep_moves.
        for &(m, legal) in &all {
            if m.special != EnPassant {
                let mut checked = None;
                p.visit_checked(m, p.pins(p.turn), threats.checkers, &mut |_, ok| {
                    checked = Some(ok);
                    false
                });
                assert_eq!(checked, Some(legal), "{fen} {m:?}");
            }
        }
        // Search sorts even the rejected candidates before filtering them.
        let (tactical, quiet): (Vec<_>, Vec<_>) =
            all.into_iter().partition(|&(m, _)| match m.special {
                Promote(k) => k == Queen,
                _ => p.captured(m) != Empty,
            });
        assert_eq!(collect(MoveSet::Tactical), tactical, "{fen}");
        assert_eq!(collect(MoveSet::Quiet), quiet, "{fen}");
        // Killers and countermoves come from other positions. Check stale
        // origins and unreachable destinations as well as generated quiets.
        for from in squares(ALL) {
            for to in squares(ALL) {
                let m = Move::new(from, to);
                if let Some(legal) = p.quiet_candidate(threats, m) {
                    assert_eq!(legal, quiet.contains(&(m, true)), "{fen} {m:?}");
                }
            }
        }
    }
}
