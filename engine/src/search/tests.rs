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

#[test]
fn search_cycle_depends_on_castling_rights_and_played_history() {
    let mut game = Game::position("fen 5k4/55/55/55/55/55/55/55/55/4K4R w K - - 0 1").unwrap();
    let mut cache = Evaluator::new().unwrap();
    // First lap loses castling rights. The next lap repeats the search root
    // for the first time. By the third lap the game has already played it.
    for (lap, cutoff) in [(1, false), (2, true), (3, false)] {
        let root = job(game.clone());
        let mut ancestors = vec![];
        for token in ["j1j2", "f10f9", "j2j1", "f9f10"] {
            let mut frame = Frame::new(game.pos);
            frame.key = game.pos.key();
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
