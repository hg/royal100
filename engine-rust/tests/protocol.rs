use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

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
