use royal100::{BUILD_ID, Codec, Engine};
use std::io::{self, BufRead, Write};
use std::{sync::mpsc, thread, time::Instant};

fn main() -> io::Result<()> {
    if std::env::args().nth(1).as_deref() != Some("--rules") {
        return uci();
    }
    let mut codec = Codec::default();
    let mut out = io::stdout().lock();
    writeln!(
        out,
        "{}",
        serde_json::json!({"protocol":1,"buildId":BUILD_ID,"ready":true})
    )?;
    out.flush()?;
    for line in io::stdin().lock().lines() {
        writeln!(out, "{}", codec.request(&line?, None))?;
        out.flush()?;
    }
    Ok(())
}

fn uci() -> io::Result<()> {
    let mut engine = Engine::new().ok_or(io::ErrorKind::OutOfMemory)?;
    let start = Instant::now();
    let clock = || start.elapsed().as_millis() as u64;
    let (tx, rx) = mpsc::channel();
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    if args.is_empty() {
        thread::spawn(move || {
            for line in io::stdin().lock().lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
            let _ = tx.send("quit".to_string());
        });
    } else {
        tx.send(args.join(" ")).unwrap();
        drop(tx)
    }
    let mut busy = false;
    loop {
        let line = if busy {
            rx.try_recv().ok()
        } else {
            Some(match rx.recv() {
                Ok(s) => s,
                Err(_) => break,
            })
        };
        if let Some(line) = line
            && !engine.command(&line, clock(), |s| println!("{s}"))
        {
            break;
        }
        busy = engine.tick(clock, |s| println!("{s}"));
        io::stdout().flush()?;
    }
    Ok(())
}
