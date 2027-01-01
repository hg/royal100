use super::*;

fn legal(p: &Position, token: &str) -> Action {
    p.inspect(false)
        .1
        .into_iter()
        .find(|a| a.to_string() == token)
        .unwrap_or_else(|| panic!("missing {token} in {}", p.fen()))
}

#[test]
fn castling_cannot_uncover_an_attack_on_the_kings_destination() {
    // The rook shields c1 or h1 until it castles. Even a stationary king
    // needs a safety check with the rook on its new square.
    for (rank, right, castle) in [
        ("rR2K5", "Q", "e1b1"),
        ("rRK7", "Q", "c1b1"),
        ("4K3Rr", "K", "e1i1"),
        ("7KRr", "K", "h1i1"),
    ] {
        let p = Position::parse(&format!(
            "5k4/55/55/55/55/55/55/55/55/{rank} w {right} - - 0 1"
        ))
        .unwrap();
        assert_eq!(p.checkers(), 0);
        let (outcome, moves) = p.inspect(false);
        assert_eq!(outcome, Outcome::Live);
        assert!(!moves.iter().any(|a| a.to_string() == castle), "{rank}");
    }
}

#[test]
fn only_the_kings_castling_path_must_be_safe() {
    for (back_rank, allowed) in [
        ("1r7k", true),  // b1: rook crosses
        ("2r6k", false), // c1: king lands
        ("3r5k", false), // d1: king crosses
        ("4r4k", false), // e1: king starts in check
    ] {
        let fen = format!("{back_rank}/55/55/55/55/55/55/55/55/R3K5 w Q - - 0 1");
        let p = Position::parse(&fen).unwrap();
        let castles = p.inspect(false).1.iter().any(|a| a.to_string() == "e1a1");
        assert_eq!(castles, allowed, "{fen}");
    }
}

#[test]
fn castling_handles_overlapping_king_and_rook_squares() {
    for (rank, castle) in [
        ("6KR2", "g1h1"),  // swap
        ("7K1R", "h1j1"),  // king stays
        ("4K1R3", "e1g1"), // rook stays
    ] {
        let mut p = Position::parse(&format!(
            "r4k4/55/55/55/55/55/55/55/55/{rank} w Kq - - 98 7"
        ))
        .unwrap();
        p.play(legal(&p, castle));
        let expected = Position::parse("r4k4/55/55/55/55/55/55/55/55/6RK2 b q - - 99 7").unwrap();
        assert_eq!(p, expected, "{castle}");
    }
}

#[test]
fn a_friendly_princess_cannot_pin_the_kings_neighbours() {
    let p = Position::parse("9k/55/55/4S5/3PNP4/4K5/55/55/55/55 w - - - 0 1").unwrap();
    assert_eq!(p.pins(White), 0);
    for action in ["d6d7", "e6c7", "f6f7"] {
        legal(&p, action);
    }
}

#[test]
fn a_wall_pawn_can_capture_the_attacking_royal_unless_also_pinned() {
    // Moving any blocker opens the princess's path to e5. Both flank
    // pawns can remove her instead, unless c7 also pins d6 to the king.
    for (rank, captures) in [("4s5", &["d6e7", "f6e7"][..]), ("2b1s5", &["f6e7"][..])] {
        let fen = format!("9k/55/55/{rank}/3PNP4/4K5/55/55/55/55 w - s - 0 1");
        let p = Position::parse(&fen).unwrap();
        assert_eq!(p.checkers(), 0);
        let mut moves: Vec<_> = p
            .inspect(false)
            .1
            .into_iter()
            .filter(|a| matches!(a, Play(m) if p.at(m.from) != King))
            .map(|a| a.to_string())
            .collect();
        moves.sort();
        assert_eq!(moves, captures, "{fen}");
    }
}
