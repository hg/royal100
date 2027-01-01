use super::*;

fn job(game: Game) -> Job {
    Job {
        roots: game.pos.inspect(false).1,
        game,
        tables: Tables::default(),
        scores: Scores::new(1).unwrap(),
        shared: Arc::new(Shared::new(
            u64::MAX,
            1,
            #[cfg(target_os = "wasi")]
            Continuations::new().unwrap(),
        )),
        depth: 1,
        multi: 1,
        mate: 0,
    }
}

fn play_line<'a>(game: &mut Game, steps: impl IntoIterator<Item = &'a str>) -> Vec<Frame> {
    let mut ancestors = vec![];
    for token in steps {
        let mut frame = Frame::new(game.pos);
        frame.ply = ancestors.len();
        frame.key = game.pos.key();
        frame.checkers = Some(game.pos.checkers());
        ancestors.push(frame);
        let action = game
            .pos
            .inspect(false)
            .1
            .into_iter()
            .find(|a| a.to_string() == token)
            .unwrap();
        game.play(action);
    }
    ancestors
}

#[test]
fn search_cycle_depends_on_castling_rights_and_played_history() {
    let mut game = Game::position("fen 5k4/55/55/55/55/55/55/55/55/4K4R w K - - 0 1").unwrap();
    let mut cache = Evaluator::new().unwrap();
    // First lap loses castling rights. The next lap repeats the search root
    // for the first time. By the third lap the game has already played it.
    for (lap, cutoff) in [(1, false), (2, true), (3, false)] {
        let root = job(game.clone());
        let ancestors = play_line(&mut game, ["j1j2", "f10f9", "j2j1", "f9f10"]);
        let mut leaf = Frame::new(game.pos);
        leaf.ply = ancestors.len();
        leaf.reset(1, -INF, INF, false);
        leaf.enter(&ancestors, &root, &mut cache, 4);
        assert_eq!(leaf.phase == Phase::Done, cutoff, "lap {lap}");
        if cutoff {
            assert!(leaf.best.abs() <= 1);
        }
    }
}

#[test]
fn perpetual_check_cutoff_needs_two_played_laps_and_unbroken_checks() {
    // The rook follows the king between i and j. Starting on h instead
    // leaves Black out of check on every return trip.
    for (file, rank) in [("i", "K7R1"), ("h", "K6R2")] {
        let fen = format!("9k/55/55/55/55/55/55/55/55/{rank} w - - - 0 1");
        let lap = format!("{file}1j1 j10i10 j1{file}1 i10j10");
        let mut played = Game::new(Position::parse(&fen).unwrap());
        for laps in [1, 2] {
            play_line(&mut played, lap.split_whitespace());
            let root = job(played.clone());
            // Follow another lap in search and probe both sides of the check.
            let line = play_line(&mut played.clone(), lap.split_whitespace().cycle().take(6));
            for ply in [4, 5] {
                let leaf = &line[ply];
                let score = leaf.cycle_score(&line[..ply], &root, 0);
                if laps == 2 && file == "i" {
                    // Near draw, with a small preference against the checker.
                    let value = score.unwrap();
                    assert!(value.abs() <= 2 && value * leaf.p.turn.sign() < 0, "{lap}");
                } else {
                    assert_eq!(score, None, "{lap} after {laps} laps");
                }
            }
        }
    }
}

fn repeated_root_at_halfmove_99() -> Job {
    job(Game::position(
        "fen 9k/55/55/55/55/55/55/55/55/KR8 w - - - 95 1 moves b1b2 j10j9 b2b1 j9j10",
    )
    .unwrap())
}

#[test]
fn a_repeated_root_prefers_a_fresh_move_on_a_tie_but_keeps_both_lines() {
    // Both rook moves draw on the clock. The first in the filter would
    // repeat the previous lap, and must still be available for MultiPV.
    let mut job = repeated_root_at_halfmove_99();
    let repeat = Play(Move::new(Sq(1), Sq(11)));
    let fresh = Play(Move::new(Sq(1), Sq(2)));
    job.roots = vec![repeat, fresh];
    job.multi = 2;
    let mut search = Search::new(job, 0);
    let mut cache = Evaluator::new().unwrap();
    while !search.done {
        search.step(&mut cache);
    }
    assert_eq!(search.answers.len(), 2);
    for (answer, action) in search.answers.iter().zip([fresh, repeat]) {
        assert_eq!(answer.score, 0);
        assert_eq!(answer.line, [action]);
    }
}

#[test]
fn widening_the_window_at_a_repeated_root_keeps_the_search_depth() {
    // A round trip restores the board and rights. Every move now draws
    // on the clock, so a window just below zero must fail high.
    let mut job = repeated_root_at_halfmove_99();
    job.depth = 4;
    let mut search = Search::new(job, 0);
    search.depth = 4;
    search.stack[0].reset(4, -2, -1, false);
    let mut cache = Evaluator::new().unwrap();
    assert!(!search.step(&mut cache));
    assert!(search.answers.is_empty());
    assert!(search.stack[0].beta > 0);
    assert_eq!(search.stack[0].depth, 4);
    assert!(search.step(&mut cache));
    assert_eq!(search.answers[0].score, 0);
}

#[test]
fn successive_fail_highs_in_large_positions_and_queen_endings_keep_completed_depth() {
    // Feed successive lower bounds to the aspiration loop. The window
    // must grow without publishing a shallow result as a new iteration.
    for position in [
        "fen 3R6/1kr7/55/3K6/p1N7/55/55/55/55/55 w - - - 0 82",
        "fen 55/55/55/55/5K1P2/7q2/5R4/3k6/55/55 b - - - 9 100",
    ] {
        let mut job = job(Game::position(position).unwrap());
        job.depth = 8;
        let mut search = Search::new(job, 0);
        search.depth = 8;
        search.answers.push(Answer {
            depth: 7,
            ..Answer::default()
        });
        search.begin();
        for _ in 0..3 {
            let beta = search.stack[0].beta;
            search.stack[0].finish(beta);
            assert!(!search.iteration());
            assert!(search.stack[0].beta > beta);
            assert_eq!(search.answers[0].depth, 7);
            assert!(
                search.stack[0].depth >= search.answers[0].depth,
                "{position}"
            );
        }
    }
}

#[test]
fn saved_pawn_pushes_do_not_disappear_from_the_move_picker() {
    // In these pawn-table races only a5 wins. A killer or countermove
    // from another branch may reorder a legal push, never remove it.
    for (fen, from) in [
        ("55/55/55/55/55/55/55/2k7/P9/K9 w - - - 99 1", Sq(10)),
        ("55/55/55/55/55/55/55/Pk8/55/K9 w - - - 99 1", Sq(20)),
    ] {
        let p = Position::parse(fen).unwrap();
        let job = job(Game::new(p));
        let push = Move::new(from, Sq(40));
        assert!(job.roots.contains(&Play(push)));
        let mut frame = Frame::new(p);
        frame.reset(3, -INF, INF, false);
        frame.ply = 1;
        frame.refutations = [Some(push), None, Some(push)];
        frame.enter(&[Frame::new(p)], &job, &mut Evaluator::new().unwrap(), 1);
        let picked: Vec<_> = std::iter::from_fn(|| frame.next_move(&job.shared, false)).collect();
        assert_eq!(picked.len(), job.roots.len(), "{fen}: {picked:?}");
        for a in job.roots {
            assert!(picked.contains(&a), "{fen}: missing {a}");
        }
    }
}

#[test]
fn quiescence_searches_the_only_escape_from_check() {
    let mut cache = Evaluator::new().unwrap();
    for (fen, check, escape) in [
        // Moving the bishop uncovers a second check. The king must step
        // onto an empty square even though the normal search depth ran out.
        (
            "r8k/55/55/55/55/b9/55/55/7R2/K9 b - - - 0 1",
            "a5c3",
            "a1b1",
        ),
        // The king is boxed in. The en passant destination is empty too.
        (
            "55/55/55/2K7/k1N7/2p7/55/2N7/1P8/55 w - - - 23 2",
            "b2b5",
            "c5b4",
        ),
    ] {
        let root = job(Game::new(Position::parse(fen).unwrap()));
        let checked = Game::position(&format!("fen {fen} moves {check}"))
            .unwrap()
            .pos;
        assert_ne!(checked.checkers(), 0);
        assert!(checked.has_moves());
        let moves = checked.inspect(false).1;
        assert_eq!(moves.len(), 1);
        assert_eq!(moves[0].to_string(), escape);

        let parent = Frame::new(root.game.pos);
        let mut leaf = Frame::new(checked);
        leaf.ply = 1;
        leaf.reset(0, -INF, INF, false);
        leaf.enter(&[parent], &root, &mut cache, 1);
        assert!(leaf.phase == Phase::Pick, "{fen}");
        let mut child = Frame::new(checked);
        leaf.pick(&mut child, &root, false);
        let mut expected = checked;
        expected.play(moves[0]);
        assert_eq!(child.p, expected, "{escape}");
    }
}

#[test]
fn quiescence_cannot_skip_a_compulsory_king_capture_that_stalemates() {
    // White has a large material advantage, but Kb3 forces Qxb3 and the
    // successor on a1 has no moves. The pre-capture evaluation is irrelevant.
    let answer = search_one_move("9K/8RR/55/55/55/1Q6R1/55/2k7/55/t9 b - - - 0 1", "c3b3", 1);
    assert_eq!(answer.score, 0);
    assert_eq!(answer.line[1].to_string(), "b5b3");
}

#[test]
fn quiescence_considers_underpromotion_when_taking_the_king() {
    // bxc10=Q would stalemate the successor on a9. Promoting to a rook
    // leaves a8 open, and the two minor promotions draw on material.
    let answer = search_one_move("3k6/tP8/2K7/55/55/55/55/55/55/55 b - - - 0 1", "d10c10", 1);
    assert!(answer.score < 0);
    assert_eq!(answer.line[1].to_string(), "b9c10r");
}

#[test]
fn quiet_king_escapes_survive_pruning_when_both_princes_are_alive() {
    let fen = "55/2k7/2t7/55/55/55/8q1/55/P9/5T1K2 b - - - 0 1";
    let answer = search_one_move(fen, "i4e4", 2);
    let mut p = Position::parse(fen).unwrap();
    p.play(answer.line[0]);
    // Both princes are present, so pushing a2 is legal. It would give
    // away the king for free. Allow any reply that removes the attack.
    assert_eq!(p.checkers(), 0);
    assert_ne!(p.checking(Black), 0);
    let replies = p.inspect(false).1;
    assert!(replies.iter().any(|a| a.to_string() == "a2a3"));
    assert!(replies.contains(&answer.line[1]));
    p.play(answer.line[1]);
    assert_eq!(p.checking(Black), 0);
}

fn search_one_move(fen: &str, token: &str, depth: i32) -> Answer {
    let mut job = job(Game::new(Position::parse(fen).unwrap()));
    job.depth = depth;
    job.roots.retain(|a| a.to_string() == token);
    assert_eq!(job.roots.len(), 1);
    let mut search = Search::new(job, 0);
    let mut cache = Evaluator::new().unwrap();
    while !search.done {
        search.step(&mut cache);
    }
    search.answers.pop().unwrap()
}

#[test]
fn declining_coronation_avoids_an_impossible_king_capture() {
    // Rxj8 checks j10. A new queen on a9 would have to take the king
    // on a1, leaving j10 in check. Keeping the princess allows a king move.
    let fen = "9k/s9/9q/55/55/55/55/55/9R/K8T w - s - 0 1";
    let answer = search_one_move(fen, "j2j8", 1);
    let mut p = Position::parse(fen).unwrap();
    p.play(answer.line[0]);
    assert!(p.pending);
    let mut crowned = p;
    crowned.play(Accept);
    assert_ne!(crowned.checking(Black), 0);
    assert_eq!(crowned.inspect(false).0, Outcome::Mate);

    assert_eq!(answer.line[1], Decline);
    p.play(Decline);
    assert!(p.inspect(false).1.contains(&answer.line[2]));
    p.play(answer.line[2]);
    assert_eq!(p.checking(White), 0);
}

#[test]
fn coronation_search_keeps_the_side_and_depth_for_the_only_evasion() {
    // The capture on j8 checks the king. Only a crowned queen can reach
    // j9 to interpose. Declining is mate on this very ply.
    let game =
        Game::position("fen 9k/s9/9q/55/55/55/55/55/9R/3K4R1 w - s - 0 1 moves j2j8").unwrap();
    let mut job = job(game);
    assert!(job.game.pos.pending);
    job.multi = 2;
    let mut search = Search::new(job, 0);
    let mut cache = Evaluator::new().unwrap();
    while !search.done {
        search.step(&mut cache);
    }
    let [safe, mated] = search.answers.as_slice() else {
        panic!("expected both coronation choices");
    };
    assert_eq!(safe.line[0], Accept);
    assert_eq!(safe.line[1].to_string(), "a9j9");
    assert!(safe.score > mated.score);
    assert_eq!(mated.line, [Decline]);
    assert_eq!(mated.score, -MATE);
}
