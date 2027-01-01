use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

#[test]
fn reference_evaluations() {
    // White-relative eval output from afb9728 except where noted.
    let mut engine = royal100::Engine::new().unwrap();
    for (root, score) in [
        // The first three positions now score Black's space on ranks 7–9.
        ("startpos", "0.14"),
        ("startpos moves e2e5 e9e6 b1c3 i10h8", "-0.01"),
        // Blocked d10-f10 royal path. Kingside shelter also uses the
        // actual h-file destination. The e1 king traps the a1 rook,
        // while the a10 rook has room to move down the file.
        (
            "fen r11skqtb1r/11p1pppppp/11n1111n11/1111111111/pp1p111111/1111P11111/111P1P1111/11P1BQP111/PP1N1T1PPP/R11SK111NR w KQkq Ss d8d6 0 11",
            "1.46",
        ),
        (
            "fen 1r8/2k3p2p/2t7/3r1n1p2/pp3P4/3P2P1P1/1QP1q5/7N2/P6PK1/1R3T3R b - - - 0 33 moves e4i4 i2h1 i4e4 h1i2 e4i4 i2h1 i4e4 h1i2 e4i4 i2h1",
            "1.69",
        ),
        (
            "fen 55/55/4r3k1/55/55/55/5K4/55/55/55 w - - - 64 124",
            "-3.06",
        ),
        (
            "fen 55/55/8k1/6KN2/55/55/2B7/55/55/55 w - - - 37 104",
            "7.72",
        ),
    ] {
        engine.command(&format!("position {root}"), 0, |s| panic!("{s}"));
        let mut lines = vec![];
        engine.command("eval", 0, |s| lines.push(s));
        assert_eq!(
            lines,
            [format!("Final evaluation: {score} (white side)")],
            "{root}"
        );
    }
}

#[test]
fn flushed_rules_and_clean_eof() {
    let mut worker = Command::new(env!("CARGO_BIN_EXE_royal100"))
        .arg("--rules")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut replies = BufReader::new(worker.stdout.take().unwrap()).lines();
    let ready = replies.next().unwrap().unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&ready).unwrap(),
        serde_json::json!({"ready":true,"protocol":1,"buildId":royal100::BUILD_ID})
    );
    writeln!(worker.stdin.as_mut().unwrap(), "{{").unwrap();
    assert!(replies.next().unwrap().unwrap().contains("invalid_request"));
    drop(worker.stdin.take());
    assert!(worker.wait().unwrap().success());
    assert!(replies.next().is_none());
}
