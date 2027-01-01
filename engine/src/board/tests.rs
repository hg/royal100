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
fn royal_960_requires_clear_paths_for_both_castling_pieces() {
    // Try every starting pair with a third piece anywhere on the rank.
    // The two paths can overlap, cross or extend outside the starting pair.
    for king in 1..9 {
        for rook in (0..10).filter(|&r| r != king) {
            let back = if rook == 9 { "k9" } else { "9k" };
            let (king_to, rook_to) = if rook < king { (2, 3) } else { (7, 6) };
            let path = |a: u8, b: u8| a.min(b)..=a.max(b);
            for blocker in (0..10).filter(|&s| s != king && s != rook) {
                let mut rank = [b'1'; 10];
                rank[king as usize] = b'K';
                rank[rook as usize] = b'R';
                rank[blocker as usize] = b'N';
                let rank = str::from_utf8(&rank).unwrap();
                let right = char::from(b'A' + rook);
                let fen = format!("{back}/55/55/55/55/55/55/55/55/{rank} w {right} - - 0 1");
                let mut p = Position::parse(&fen).unwrap();
                let castle = Play(Move {
                    from: Sq(king),
                    to: Sq(rook),
                    special: Castle,
                });
                let blocked = path(king, king_to).contains(&blocker)
                    || path(rook, rook_to).contains(&blocker);
                assert_eq!(p.inspect(false).1.contains(&castle), !blocked, "{fen}");
                if !blocked {
                    p.play(castle);
                    assert_eq!(p.king(White), Sq(king_to), "{fen}");
                    assert_eq!(p.of(Rook), Sq(rook_to).bit(), "{fen}");
                    assert_eq!(p.of(Knight), Sq(blocker).bit(), "{fen}");
                    assert_eq!(Position::parse(&p.fen()), Some(p), "{fen}");
                }
            }
        }
    }
}

#[test]
fn castling_right_stays_with_the_named_rook_after_the_outer_rook_is_taken() {
    let position = |right| {
        Position::parse(&format!(
            "5k4/55/55/55/55/55/55/55/8b1/3K3R1R b {right} - - 5 10"
        ))
        .unwrap()
    };
    let mut inner = position("H");
    let mut outer = position("K");
    assert_eq!(outer, position("J"));
    assert_ne!(inner.key(), outer.key());

    // After Bxj1, h1 is the outermost rook. Its existing right is now
    // written K, but it cannot inherit a right that belonged to j1.
    for p in [&mut inner, &mut outer] {
        p.play(legal(p, "i2j1"));
        assert_eq!(Position::parse(&p.fen()), Some(*p));
    }
    assert_eq!(
        inner.fen(),
        "5k4/55/55/55/55/55/55/55/55/3K3R1b w K - - 0 11"
    );
    assert!(!outer.can_castle());
    let castle = legal(&inner, "d1h1");
    assert!(!outer.inspect(false).1.contains(&castle));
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

#[test]
fn royal_wall_evasions_match_attacks_on_the_resulting_board() {
    // The bishop and both royals share a path beside the king. Try every
    // combination of blockers, including the shorter walls on the a-file.
    for fen in [
        "9k/55/55/2b1s5/55/2t1K4r/2N7/5R4/55/55 w - - - 0 1",
        "9k/55/55/s1b7/55/K1t7/2N7/1R8/55/55 w - - - 0 1",
    ] {
        let base = Position::parse(fen).unwrap();
        let ring = base.king(White).king();
        let mut blockers = ring;
        loop {
            let mut p = base;
            for s in squares(blockers) {
                p.toggle(s, White, Knight, true);
            }
            // No pawns, castling, coronation or forced king captures here.
            // Try every reachable square and scan enemy attacks forwards,
            // independently of the generator's checkers, pins and block masks.
            assert_eq!(p.checking(White), 0);
            let mut expected = vec![];
            for from in squares(p.side(White)) {
                for to in squares(from.attacks(p.at(from), p.all()) & !p.side(White)) {
                    let action = Play(Move::new(from, to));
                    let mut child = p;
                    child.play(action);
                    let safe = squares(child.side(Black)).all(|s| {
                        s.attacks(child.at(s), child.all()) & child.king(White).bit() == 0
                    });
                    if safe {
                        expected.push(action.to_string());
                    }
                }
            }
            let mut actual = vec![];
            p.moves(&mut actual);
            let mut actual: Vec<_> = actual.iter().map(ToString::to_string).collect();
            expected.sort();
            actual.sort();
            assert_eq!(actual, expected, "{}", p.fen());
            assert_eq!(p.has_moves(), !expected.is_empty(), "{}", p.fen());
            if blockers == 0 {
                break;
            }
            blockers = (blockers - 1) & ring;
        }
    }
}

#[test]
fn royal_table_matches_play_to_the_clock_from_every_royal_square() {
    use crate::endgame::{MATE, Store, Table};

    // With just three plies left, solve directly from the rules. Capturing
    // the royal leaves bare kings; mate at the clock still beats a draw.
    fn solve(p: Position, ply: i32) -> i32 {
        assert!(ply <= 3, "play continued past the clock: {}", p.fen());
        let (result, actions) = p.inspect(false);
        match result {
            Outcome::Mate => -MATE + ply,
            Outcome::Live => actions
                .into_iter()
                .map(|a| {
                    let mut child = p;
                    child.play(a);
                    -solve(child, ply + 1)
                })
                .max()
                .unwrap(),
            _ => 0,
        }
    }

    let mut store = Store::default();
    while !store.advance(Table::S).unwrap() {}
    // The two kings leave one escape in the corner and two on the edge
    // before we place the royal. Both royal kinds share one table.
    for fen in [
        "55/55/55/55/55/55/55/55/2K7/k9 w - - - 97 1",
        "55/55/55/55/55/55/55/4K5/55/4k5 w - - - 97 1",
    ] {
        let base = Position::parse(fen).unwrap();
        for s in squares(ALL ^ base.all()) {
            for kind in [Prince, Princess] {
                let mut p = base;
                p.toggle(s, White, kind, true);
                for turn in [White, Black] {
                    p.turn = turn;
                    if p.checking(turn) == 0 {
                        assert_eq!(store.tables.score(&p, 0), Some(solve(p, 0)), "{}", p.fen());
                    }
                }
            }
        }
    }
}

#[test]
fn one_block_can_answer_double_or_triple_check_through_a_royal_wall() {
    // The black knight vacates d6, opening the c7 bishop's diagonal and
    // the e7 princess's last path. A prince on c5 shares that same opening.
    for (rank, checks) in [("3BKP4", 2), ("2tBKP4", 3)] {
        let fen = format!("9k/55/55/2b1s5/3nPP4/{rank}/2NPPP4/55/55/55 b - - - 0 1");
        let mut p = Position::parse(&fen).unwrap();
        p.play(legal(&p, "d6b7"));
        assert_eq!(p.checkers().count_ones(), checks);
        assert!(p.has_moves(), "{}", p.fen());
        let block = legal(&p, "c4d6");
        assert_eq!(p.inspect(false).1, [block]);
        p.play(block);
        assert_eq!(p.checking(Black), 0);
    }

    // With f6 also open, Nd6 would stop only the bishop.
    let p = Position::parse("9k/55/55/1nb1s5/4P5/3BKP4/2NPPP4/55/55/55 w - - - 1 2").unwrap();
    assert!(!p.has_moves());
    assert_eq!(p.inspect(false).0, Outcome::Mate);
}

#[test]
fn en_passant_filters_each_capture_before_recording_the_push() {
    // b5xc4 would remove both shields on the fifth rank. b4xc3 leaves b5.
    let mut p = Position::parse("55/55/55/55/55/kp7R/1p8/55/2P7/K9 w - - - 17 3").unwrap();
    p.play(legal(&p, "c2c5"));
    let ep = legal(&p, "b4c3");
    let mut without = p;
    without.ep = None;
    assert_ne!(p.key(), without.key());
    assert!(!p.inspect(false).1.iter().any(|a| a.to_string() == "b5c4"));
    p.play(ep);
    assert_eq!(
        p,
        Position::parse("55/55/55/55/55/kp7R/55/2p7/55/K9 w - - - 0 4").unwrap()
    );

    // With b4 absent the push must disappear from both FEN and repetition key.
    let pinned = Position::parse("55/55/55/55/55/kpP6R/55/55/55/K9 b - - c2c5 0 3").unwrap();
    let plain = Position::parse("55/55/55/55/55/kpP6R/55/55/55/K9 b - - - 0 3").unwrap();
    assert_eq!(pinned.fen(), plain.fen());
    assert_eq!(pinned.key(), plain.key());
}

#[test]
fn en_passant_candidates_sharing_a_target_can_have_different_pins() {
    // After c2-c5 each crossed square has two potential capturers.
    // Only b5 shields c6 from the princess on a4.
    let mut p = Position::parse("55/55/55/55/2k7/1p1p6/Sp1p6/55/2P7/9K w - S - 0 1").unwrap();
    p.play(legal(&p, "c2c5"));
    let mut captures = vec![];
    for a in p.inspect(false).1 {
        if matches!(a, Play(m) if m.special == EnPassant) {
            let mut child = p;
            child.play(a);
            assert_eq!(child.checking(White), 0, "{a}");
            assert_eq!(child.get(White, Pawn), 0, "{a}");
            assert_eq!(child.get(Black, Pawn).count_ones(), 4, "{a}");
            captures.push(a.to_string());
        }
    }
    captures.sort();
    assert_eq!(captures, ["b4c3", "d4c3", "d5c4"]);
}

#[test]
fn en_passant_can_replace_the_captured_pawn_on_a_rook_ray() {
    // The e-file opens during removal but the capturing pawn closes it again.
    let triple = Position::parse("55/55/55/4k5/55/3pP5/5p4/55/55/K3R5 b - - e2e5 0 1").unwrap();
    let double = Position::parse("55/55/55/4k5/55/3pP5/5p4/55/55/K3R5 b - - e3e5 0 1").unwrap();
    assert_ne!(triple.key(), double.key());
    assert_eq!(triple.pawn_key, double.pawn_key);
    assert_eq!(legal(&triple, "d5e4"), legal(&double, "d5e4"));
    let extra = legal(&triple, "f4e3");
    assert!(!double.inspect(false).1.contains(&extra));
}

#[test]
fn compulsory_king_capture_cancels_an_otherwise_legal_en_passant() {
    // With a prince on j1, White can uncover the f3-d1 diagonal. Black
    // must then take the king, even though d4 could normally take on e3.
    let mut p = Position::parse("9k/55/55/55/55/55/3p6/5b4/4P5/3K5T w - - - 0 1").unwrap();
    let push = legal(&p, "e2e5");
    p.play(push);
    assert_eq!(p.fen(), "9k/55/55/55/55/4P5/3p6/5b4/55/3K5T b - - - 0 1");
    assert_eq!(p.inspect(false).1, [legal(&p, "f3d1")]);

    let mut safe = Position::parse("9k/55/55/55/55/55/3p6/5b4/4P5/2K6T w - - - 0 1").unwrap();
    safe.play(legal(&safe, "e2e5"));
    assert!(matches!(legal(&safe, "d4e3"), Play(m) if m.special == EnPassant));
}

#[test]
fn a_promotion_can_attack_the_king_through_the_vacated_pawn_square() {
    // Both princes are alive. White may leave a1 under attack by the
    // rook, except when the promoted piece itself attacks Black's king.
    for (board, target, allowed) in [
        ("r8t/4P5/55/4k5/55/55/55/55/55", "e9e10", "bn"),
        ("r4n3t/4P5/3k6/55/55/55/55/55/55", "e9f10", "rn"),
    ] {
        for (rank, safe) in [("K8T", false), ("1K7T", true)] {
            let fen = format!("{board}/{rank} w - - - 0 1");
            let p = Position::parse(&fen).unwrap();
            assert_eq!(p.checkers(), 0);
            assert_eq!(p.checking(Black) == 0, safe);
            let moves = p.inspect(false).1;
            for piece in ['q', 'r', 'b', 'n'] {
                let token = format!("{target}{piece}");
                assert_eq!(
                    moves.iter().any(|a| a.to_string() == token),
                    safe || allowed.contains(piece),
                    "{fen} {token}"
                );
            }
        }
    }
}

#[test]
fn mandatory_king_capture_still_respects_pins_and_promotion() {
    // The e8 knight attacks f10 but moving it would expose e1. Even the
    // free pawn on b2 cannot save White, and mate precedes the clock draw.
    let p = Position::parse("4rk3r/t9/4N5/55/55/55/55/55/1P8/4K5 w kq - - 100 1").unwrap();
    assert_eq!(p.checkers(), 0);
    assert!(!p.has_moves());
    assert_eq!(p.inspect(false).0, Outcome::Mate);

    // A second attacker can take the king. The successor inherits neither
    // castling right, and the pawn must promote even on this capture.
    let p = Position::parse("4rk3r/t5P3/4N5/55/55/55/55/55/1P8/4K5 w kq - - 99 1").unwrap();
    assert!(p.has_moves());
    let moves = p.inspect(false).1;
    assert_eq!(moves.len(), 4);
    for piece in ['q', 'r', 'b', 'n'] {
        let mut child = p;
        child.play(legal(&p, &format!("g9f10{piece}")));
        let fen = format!(
            "4r{}3r/k9/4N5/55/55/55/55/55/1P8/4K5 b - - - 0 1",
            piece.to_ascii_uppercase()
        );
        assert_eq!(child, Position::parse(&fen).unwrap());
    }
}

#[test]
fn compulsory_capture_can_end_check_by_turning_the_prince_into_a_king() {
    // Nd6-b7 opens the c7 prince's attack on e5 and the d4 rook's
    // attack on d8. After Rxd8 the new king on c7 cannot reach e5.
    let mut p = Position::parse("55/55/3k6/2t7/3n6/4K5/3R6/55/55/55 b - - - 0 1").unwrap();
    p.play(legal(&p, "d6b7"));
    assert_eq!(p.checkers(), p.of(Prince));
    let capture = legal(&p, "d4d8");
    assert_eq!(p.inspect(false).1, [capture]);
    assert!(p.has_moves());
    p.play(capture);
    assert_eq!(
        p,
        Position::parse("55/55/3R6/1nk7/55/4K5/55/55/55/55 b - - - 0 2").unwrap()
    );
    assert_eq!(p.checking(Black), 0);

    // The same change of reach frees a rook shielding e5 on d6.
    let p = Position::parse("55/55/3k6/2t7/3R6/4K5/55/55/55/55 w - - - 1 2").unwrap();
    assert_eq!(p.checkers(), 0);
    assert_eq!(p.inspect(false).1, [legal(&p, "d6d8")]);

    // The same capture would expose a bishop on c3. And an adjacent
    // prince still attacks the king after succession.
    for fen in [
        "55/55/3k6/1nt7/55/4K5/3R6/2b7/55/55 w - - - 1 2",
        "55/55/55/55/3t6/4K5/3R3k2/55/55/55 w - - - 1 2",
    ] {
        let p = Position::parse(fen).unwrap();
        assert_eq!(p.checkers(), p.of(Prince));
        assert_eq!(p.inspect(false).0, Outcome::Mate, "{fen}");
    }
}

#[test]
fn escaping_check_by_taking_a_queen_must_also_survive_coronation() {
    // Both pieces can remove the checking queen. Rxb2 opens the a-file to
    // a possible crown on a9, whereas Kxb2 moves the king off that file.
    let mut p = Position::parse("9k/s9/55/55/55/55/55/55/Rq8/K9 w - s - 0 1").unwrap();
    let spent = Position::parse("9k/s9/55/55/55/55/55/55/Rq8/K9 w - - - 0 1").unwrap();
    legal(&spent, "a2b2");
    let escape = legal(&p, "a1b2");
    assert_eq!(p.inspect(false).1, [escape]);
    p.play(escape);
    p.play(legal(&p, "accept"));
    assert_eq!(p.checking(Black), 0);

    // Bxa3 keeps a piece between the new queen and the king.
    let mut p = Position::parse("8k1/s9/55/55/55/55/55/q9/1B8/K9 w - s - 0 1").unwrap();
    p.play(legal(&p, "b2a3"));
    p.play(legal(&p, "accept"));
    assert_eq!(p.checking(Black), 0);
}

#[test]
fn exchange_accounts_for_promotion_on_either_side_of_a_recapture() {
    // Compare the threshold shortcut with playing out legal captures on
    // the target. Both sides can stop, including after a promotion.
    fn gain(mut p: Position, m: Move) -> i32 {
        let mut value = p.captured(m).value();
        if let Promote(k) = m.special {
            value += k.value() - Pawn.value();
        }
        p.play(Play(m));
        let mut reply = 0;
        for a in p.inspect(false).1 {
            if let Play(next) = a
                && next.to == m.to
            {
                reply = reply.max(gain(p, next));
            }
        }
        value - reply
    }
    for (fen, token) in [
        // Nxb1 looks profitable until cxb1=Q. A rook on b4 can take
        // the new queen, leaving only the pawn's original value gained.
        ("9k/55/55/55/55/55/55/9K/2pN6/1r8 w - - - 0 1", "d2b1"),
        ("9k/55/55/55/55/55/1R8/9K/2pN6/1r8 w - - - 0 1", "d2b1"),
        // On c1 the rook pins the pawn, ruling out the promotion.
        ("2k7/55/55/55/55/55/55/9K/2pN6/1rR7 w - - - 0 1", "d2b1"),
        // Qxb10+ wins the knight: ...Nxb10 allows axb10=Q.
        ("1n7k/P9/n9/1Q8/55/55/55/55/55/8K1 w - - - 0 1", "b7b10"),
    ] {
        let p = Position::parse(fen).unwrap();
        let Play(m) = legal(&p, token) else {
            unreachable!()
        };
        let score = gain(p, m);
        assert!(p.see(m, score), "{fen}: {score}");
        assert!(!p.see(m, score + 1), "{fen}: {score}");
    }
}

#[test]
fn exchange_can_continue_after_a_royal_takes_a_defended_piece() {
    // The rook guards d5. A prince or princess can take there anyway,
    // uncovering the f7 bishop for the final recapture.
    for royal in [Prince, Princess] {
        let fen = format!(
            "9k/55/55/5b4/4{}5/R2p6/2T7/55/55/K9 w - - - 0 1",
            royal.letter(Black)
        );
        let start = Position::parse(&fen).unwrap();
        let Play(capture) = legal(&start, "c4d5") else {
            unreachable!()
        };
        let mut p = start;
        let mut gain = 0;
        for token in ["c4d5", "e6d5", "a5d5", "f7d5"] {
            let Play(m) = legal(&p, token) else {
                unreachable!()
            };
            gain += p.turn.sign() * p.captured(m).value();
            p.play(Play(m));
        }
        assert!(start.see(capture, gain), "{fen}");
        assert!(!start.see(capture, gain + 1), "{fen}");
    }
}

#[test]
fn exchange_counts_a_pinned_recapture_only_after_the_pinner_leaves() {
    // e7 cannot recapture Qxd6 while the rook pins it to e10.
    let p = Position::parse("4k5/55/55/4p5/3p6/55/55/55/55/K2QR5 w - - - 0 1").unwrap();
    let Play(capture) = legal(&p, "d1d6") else {
        unreachable!()
    };
    assert!(p.see(capture, Pawn.value()));
    assert!(!p.see(capture, Pawn.value() + 1));

    // If the pinning rook itself takes the pawn, e7xd6 wins the rook.
    let p = Position::parse("4k5/55/55/4p5/3pR5/55/55/55/55/K9 w - - - 0 1").unwrap();
    let Play(capture) = legal(&p, "e6d6") else {
        unreachable!()
    };
    assert!(!p.see(capture, 0));
}

#[test]
fn exchange_can_recapture_along_the_pin() {
    // Qe6 loses the queen for a rook. The black rook still shields e10
    // from the rook on e1 after taking the queen.
    let mut p = Position::parse("4k5/55/55/4r5/55/3Q6/55/55/55/K3R5 w - - - 0 1").unwrap();
    let Play(offer) = legal(&p, "d5e6") else {
        unreachable!()
    };
    let safe = p.see(offer, 0);
    p.play(Play(offer));
    p.play(legal(&p, "e7e6"));
    legal(&p, "e1e6");
    assert!(!safe);
}

#[test]
fn exchange_ignores_an_unrelated_pin_when_the_pinner_moves() {
    // Rxd6 releases e7. The a10 rook still pins c10, not the e7 pawn.
    let mut p = Position::parse("R1n1k5/55/55/4p5/3pR5/55/55/55/55/K9 w - - - 0 1").unwrap();
    let Play(capture) = legal(&p, "e6d6") else {
        unreachable!()
    };
    let safe = p.see(capture, 0);
    p.play(Play(capture));
    legal(&p, "e7d6");
    assert!(!safe);
}

#[test]
fn exchange_excludes_recaptures_that_open_a_royal_wall() {
    // After Qxc5, d6xc5 would answer the queen's check but open the
    // princess's path through d6. Black can only move the king.
    let mut p = Position::parse("55/55/55/4S5/3ppp4/2p1k5/55/55/55/K1Q7 w - - - 0 1").unwrap();
    let Play(capture) = legal(&p, "c1c5") else {
        unreachable!()
    };
    let wins_pawn = p.see(capture, Pawn.value());
    p.play(Play(capture));
    let (outcome, replies) = p.inspect(false);
    assert_eq!(outcome, Outcome::Live);
    assert!(
        replies
            .iter()
            .all(|a| matches!(a, Play(m) if p.at(m.from) == King))
    );
    assert!(wins_pawn);
}
