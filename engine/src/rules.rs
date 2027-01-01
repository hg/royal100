use crate::board::*;
use crate::geometry::*;
use serde::Serialize;
use serde_json::{Value, json};

#[derive(Clone)]
pub struct Game {
    pub pos: Position,
    // Only board plies have predecessors. A choice changes the current position in place.
    pub history: Vec<u64>,
}
impl Game {
    pub fn new(pos: Position) -> Self {
        Self {
            pos,
            history: vec![],
        }
    }
    pub fn play(&mut self, a: Action) {
        if matches!(a, Play(_)) {
            self.history.push(self.pos.key())
        }
        self.pos.play(a)
    }
    pub fn position(command: &str) -> Result<Self, &'static str> {
        let (base, moves) = command.split_once(" moves").unwrap_or((command, ""));
        let text = if base == "startpos" {
            START
        } else {
            base.strip_prefix("fen ").ok_or("invalid_position")?
        };
        let mut g = Game::new(Position::parse(text).ok_or("invalid_position")?);
        for token in moves.split_ascii_whitespace() {
            let mut actions = vec![];
            g.pos.moves(&mut actions);
            // Search lines use rules actions, including coronation choices.
            // A normal king step takes precedence over a legacy castle alias.
            let a = actions
                .iter()
                .copied()
                .find(|a| a.to_string() == token)
                .or_else(|| {
                    actions.into_iter().find(
                        |a| matches!(a, Play(m) if m.special == Castle && m.legacy() == token),
                    )
                })
                .ok_or("illegal_action")?;
            g.play(a)
        }
        Ok(g)
    }
}

#[derive(Clone, Serialize)]
struct Pending {
    before: String,
    capture: String,
}
#[derive(Clone, Serialize)]
struct Record {
    action: String,
    #[serde(flatten)]
    movement: Option<Movement>,
}
#[derive(Clone, Serialize)]
struct Movement {
    moving: char,
    captured: Option<char>,
    #[serde(skip_serializing_if = "Option::is_none")]
    promotion: Option<char>,
    #[serde(skip_serializing_if = "Option::is_none")]
    castle: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    fen: String,
    turn: &'static str,
    half_moves: u32,
    checkers: Vec<String>,
    pending: Option<Pending>,
    legal: Vec<String>,
    result: Value,
    record: Option<Record>,
}
struct Replay {
    game: Game,
    pending: Option<Pending>,
    record: Option<Record>,
}
impl Replay {
    fn load(base: &Value) -> Option<Self> {
        let expected = Position::parse(base["fen"].as_str()?)?;
        let context = &base["pending"];
        let mut r = Self {
            game: Game::new(expected),
            pending: None,
            record: None,
        };
        if !context.is_null() {
            if context.as_object()?.len() != 2 {
                return None;
            }
            r.game.pos = Position::parse(context["before"].as_str()?)?;
            r.append(&context["capture"], false)?;
            if !r.game.pos.pending || r.game.pos.fen() != expected.fen() {
                return None;
            }
        }
        Some(r)
    }
    fn append(&mut self, token: &Value, legacy: bool) -> Option<()> {
        let text = token.as_str()?;
        let p = self.game.pos;
        let a = p
            .inspect(legacy)
            .1
            .into_iter()
            .find(|a| a.to_string() == text)?;
        let movement = if let Play(m) = a {
            let victim = p.captured(m);
            Some(Movement {
                moving: p.at(m.from).letter(p.turn),
                captured: (victim != Empty).then(|| victim.letter(!p.turn)),
                promotion: if let Promote(k) = m.special {
                    Some(k.letter(Black))
                } else {
                    None
                },
                castle: (m.special == Castle).then(|| m.legacy()),
            })
        } else {
            None
        };
        self.game.play(a);
        self.record = Some(Record {
            action: text.into(),
            movement,
        });
        self.pending = self.game.pos.pending.then(|| Pending {
            before: p.fen(),
            capture: text.into(),
        });
        Some(())
    }
    fn snapshot(&self) -> Snapshot {
        let p = &self.game.pos;
        let (outcome, actions) = p.inspect(false);
        let result = match outcome {
            Outcome::Live => Value::Null,
            Outcome::Mate => json!({"state":"Win","reason":"Mate","side":(!p.turn).name()}),
            draw => json!({"state":"Draw","reason":format!("{draw:?}")}),
        };
        Snapshot {
            fen: p.fen(),
            turn: p.turn.name(),
            half_moves: p.half,
            checkers: squares(p.checkers()).map(|s| s.to_string()).collect(),
            pending: self.pending.clone(),
            legal: actions.iter().map(ToString::to_string).collect(),
            result,
            record: self.record.clone(),
        }
    }
}
fn verify(p: Position) -> bool {
    let mut moves = vec![];
    p.moves(&mut moves);
    if p.has_moves() != (!p.pending && !moves.is_empty()) {
        return false;
    }
    p.inspect(false).1.into_iter().all(|a| {
        let mut child = p;
        child.play(a);
        let Some(mut fresh) = Position::parse(&child.fen()) else {
            return false;
        };
        if (child.key() != fresh.key()) != child.pending {
            return false;
        }
        fresh.pending = child.pending;
        fresh.moves(&mut moves);
        fresh == child && child.has_moves() == (!child.pending && !moves.is_empty())
    })
}

#[derive(Default)]
pub struct Codec {
    staged: Option<(String, Game)>,
}
impl Codec {
    pub fn request(&mut self, line: &str, root: Option<&mut Game>) -> String {
        let req: Value = serde_json::from_str(line).unwrap_or_default();
        let id = req["id"].as_str().unwrap_or_default();
        let fail = |code: &str| json!({"id":id,"code":code}).to_string();
        if id.is_empty() || id.len() > 128 {
            return fail("invalid_request");
        }
        let op = req["op"].as_str().unwrap_or_default();
        if op == "install"
            && let Some(root) = root
        {
            if self
                .staged
                .as_ref()
                .is_none_or(|(key, _)| req["verified"] != *key)
            {
                return fail("invalid_history");
            }
            *root = self.staged.take().unwrap().1;
            return json!({"id":id,"installed":true}).to_string();
        }
        if !matches!(op, "inspect" | "apply" | "replay" | "verify") {
            return fail("invalid_request");
        }
        if op == "replay" {
            self.staged = None
        }
        let Some(mut replay) = Replay::load(&req["position"]) else {
            return fail("invalid_position");
        };
        if op == "verify" && !verify(replay.game.pos) {
            return fail("inconsistent_branch");
        }
        if op == "replay" {
            let Some(actions) = req["actions"].as_array().filter(|v| v.len() <= 512) else {
                return fail("invalid_request");
            };
            let mut states = vec![replay.snapshot()];
            for (index, token) in actions.iter().enumerate() {
                if replay
                    .append(token, req["allowPastInsufficientMaterial"] == true)
                    .is_none()
                {
                    return json!({"id":id,"code":"illegal_action","index":index}).to_string();
                }
                states.push(replay.snapshot())
            }
            if root.is_some() {
                self.staged = Some((id.into(), replay.game))
            }
            #[derive(Serialize)]
            struct Response<'a> {
                id: &'a str,
                states: Vec<Snapshot>,
            }
            return serde_json::to_string(&Response { id, states }).unwrap();
        }
        if op == "apply" && replay.append(&req["action"], false).is_none() {
            return fail("illegal_action");
        }
        #[derive(Serialize)]
        struct Response<'a> {
            id: &'a str,
            state: Snapshot,
        }
        serde_json::to_string(&Response {
            id,
            state: replay.snapshot(),
        })
        .unwrap()
    }
}

#[test]
fn restored_coronation_records_only_board_plies_in_history() {
    let before = "9k/55/9s/55/55/55/55/55/R8q/K9 w - s - 73 12";
    let fen = "9k/55/9s/55/55/55/55/55/9R/K9 b - s - 0 12";
    let checkpoint = json!({"fen":fen, "pending":{"before":before, "capture":"a2j2"}});
    let initial_key = Position::parse(before).unwrap().key();
    let plain = Position::parse(fen).unwrap();
    for (choice, piece) in [("accept", "q"), ("decline", "s")] {
        let mut replay = Replay::load(&checkpoint).unwrap();
        assert_ne!(replay.game.pos.key(), plain.key());
        assert_eq!(replay.game.history, [initial_key]);
        assert!(replay.append(&json!("j8j7"), false).is_none());

        replay.append(&json!(choice), false).unwrap();
        let resolved =
            Position::parse(&format!("9k/55/9{piece}/55/55/55/55/55/9R/K9 b - - - 0 12")).unwrap();
        assert_eq!(replay.game.pos, resolved);
        assert_ne!(resolved.key(), plain.key());
        assert_eq!(replay.game.history, [initial_key]);
        replay.append(&json!("j8j7"), false).unwrap();
        assert_eq!(replay.game.history, [initial_key, resolved.key()]);

        // Taking the newly crowned queen cannot open another decision.
        replay.append(&json!("j2j7"), false).unwrap();
        assert!(replay.pending.is_none());
        assert_eq!(
            replay.game.pos,
            Position::parse("9k/55/55/9R/55/55/55/55/55/K9 b - - - 0 13").unwrap()
        );
    }
}

#[test]
fn a_crowned_queen_can_trigger_the_other_sides_coronation() {
    let start = "9k/55/9s/55/55/55/8S1/55/Q8q/K9 w - Ss - 17 23";
    let mut replay = Replay::load(&json!({"fen":start})).unwrap();
    for action in ["a2j2", "accept", "j8j2"] {
        replay.append(&json!(action), false).unwrap();
    }

    // A checkpoint taken here must retain Black's crowned queen in the
    // pre-capture position and leave only White's decision outstanding.
    let state = serde_json::to_value(replay.snapshot()).unwrap();
    assert_eq!(
        state["pending"],
        json!({
            "before": "9k/55/9q/55/55/55/8S1/55/9Q/K9 b - S - 0 23",
            "capture": "j8j2"
        })
    );
    let mut restored = Replay::load(&state).unwrap();
    assert_eq!(restored.game.pos, replay.game.pos);
    restored.append(&json!("accept"), false).unwrap();
    assert_eq!(
        restored.game.pos.fen(),
        "9k/55/55/55/55/55/8Q1/55/9q/K9 w - - - 0 24"
    );
    assert!(restored.pending.is_none());
}

#[test]
fn legacy_replay_bypasses_material_draw_but_stops_at_the_clock_limit() {
    let mut replay =
        Replay::load(&json!({"fen":"9k/55/55/55/55/55/55/55/55/KN8 w - - - 99 1"})).unwrap();
    let step = json!("b1c3");
    assert!(replay.append(&step, false).is_none());
    replay.append(&step, true).unwrap();
    let p = replay.game.pos;
    assert_eq!(p.inspect(false).0, Outcome::InsufficientMaterial);
    assert_eq!(p.inspect(true).0, Outcome::FiftyMoves);
    assert!(replay.append(&json!("j10i9"), true).is_none());
}

#[test]
fn seeded_reconstruction() {
    let mut seed = 319_u64;
    for _ in 0..3 {
        let mut p = Position::parse(START).unwrap();
        let mut stack = vec![];
        for _ in 0..90 {
            assert!(verify(p), "{}", p.fen());
            let moves = p.inspect(false).1;
            if moves.is_empty() {
                break;
            }
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            stack.push(p);
            p.play(moves[seed as usize % moves.len()]);
        }
        while let Some(previous) = stack.pop() {
            p = previous
        }
        assert_eq!(p, Position::parse(START).unwrap())
    }
}
