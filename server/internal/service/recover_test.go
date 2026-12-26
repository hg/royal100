package service

import (
	"context"
	"os"
	"os/exec"
	"royal100/internal/match"
	"royal100/internal/rules"
	"royal100/internal/store"
	"testing"
	"time"
)

type scripted struct{}

func (scripted) Call(_ context.Context, r rules.Request) (rules.Reply, error) {
	b := rules.State{Position: r.Position, Turn: "white", Legal: []string{"a2a3"}}
	if r.Action != "" || r.Position.Fen == "after" {
		b.Turn = "black"
		b.Fen = "after"
		b.Legal = []string{"a9a8"}
	}
	return rules.Reply{State: b}, nil
}
func openTest(t *testing.T, path string, now func() int64) *Service {
	t.Helper()
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(db, scripted{}, now)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}
func seed(s *Service, at int64) error {
	return s.execute(work{run: func(t *store.Tx) {
		for _, a := range []string{"A", "B"} {
			t.Exec("INSERT INTO accounts VALUES(?,?,NULL,0,'')", a, a)
		}
		g := match.Start(match.State{ID: "G", Creator: "A", Guest: "B", Settings: match.Settings{Preset: "10+10"}},
			rules.State{Position: rules.Position{Fen: "before"}, Turn: "white", Legal: []string{"a2a3"}}, "A", at)
		s.save(t, g)
	}})
}
func TestKill(t *testing.T) {
	if path := os.Getenv("ROYAL_KILL_DB"); path != "" {
		s := openTest(t, path, func() int64 { return 104e6 })
		if err := seed(s, 100e6); err != nil {
			t.Fatal(err)
		}
		kill := func() { p, _ := os.FindProcess(os.Getpid()); p.Kill() }
		stage := os.Getenv("ROYAL_KILL_STAGE")
		cmd := match.Command{ID: match.ID{Window: s.Window, Nonce: "one"}, GameID: "G", Kind: "move", BoardRevision: 1, From: "a2", To: "a3"}
		if err := s.execute(work{run: func(tx *store.Tx) {
			if s.Receive(tx, "A", "original", cmd).Code != "received" {
				panic("receipt rejected")
			}
			if stage == "rollback" {
				kill()
			}
		}}); err != nil {
			t.Fatal(err)
		}
		if stage == "receipt" {
			kill()
		}
		if stage == "queued" {
			s.execute(work{run: func(tx *store.Tx) {
				s.Receive(tx, "A", "original", match.Command{ID: match.ID{Window: s.Window, Nonce: "two"}, GameID: "G", Kind: "resign"})
			}})
			kill()
		}
		j, _ := s.head("G")
		reply, _ := s.Workers.Call(s.ctx, *j.request)
		s.execute(work{run: func(tx *store.Tx) { tx.After(kill); s.resolve(tx, j, reply, nil) }})
		t.Fatal("missed kill")
	}
	for _, stage := range []string{"rollback", "receipt", "queued", "commit"} {
		t.Run(stage, func(t *testing.T) {
			path := t.TempDir() + "/test.db"
			cmd := exec.Command(os.Args[0], "-test.run=^TestKill$")
			cmd.Env = append(os.Environ(), "ROYAL_KILL_DB="+path, "ROYAL_KILL_STAGE="+stage)
			out, err := cmd.CombinedOutput()
			if err == nil || cmd.ProcessState.String() != "signal: killed" {
				t.Fatalf("%v %s", err, out)
			}
			s := openTest(t, path, func() int64 { return 3704e6 })
			if err := s.Start(); err != nil {
				t.Fatal(err)
			}
			var g match.State
			var b []byte
			if err := s.DB.Reader.QueryRow("SELECT body FROM games").Scan(&b); err != nil {
				t.Fatal(err)
			}
			store.Decode(b, &g)
			switch stage {
			case "rollback":
				if g.Result.Reason != "Timeout" || g.BoardRevision != 1 {
					t.Fatal(g)
				}
			case "receipt":
				if g.Remaining != [2]int64{606e6, 600e6} || g.Deadline != 4304e6 || g.BoardRevision != 2 {
					t.Fatal(g)
				}
			case "queued":
				if g.Result.Reason != "Resign" || g.Remaining[1] != 600e6 {
					t.Fatal(g)
				}
			case "commit":
				if g.Result.Reason != "Timeout" || g.Result.Side != "white" || g.BoardRevision != 2 {
					t.Fatal(g)
				}
			}
		})
	}
}
func TestTimer(t *testing.T) {
	s := openTest(t, t.TempDir()+"/timer.db", nil)
	if err := seed(s, time.Now().UnixMicro()-600e6+150000); err != nil {
		t.Fatal(err)
	}
	ended := make(chan match.State, 1)
	s.Publish = func(_, g match.State) {
		if g.Status == "finished" {
			ended <- g
		}
	}
	if err := s.Start(); err != nil {
		t.Fatal(err)
	}
	select {
	case g := <-ended:
		if g.Result.Reason != "Timeout" {
			t.Fatal(g)
		}
	case <-time.After(time.Second):
		t.Fatal("timer did not fire")
	}
}

func TestEndDeletesPrivateHistory(t *testing.T) {
	for _, void := range []bool{false, true} {
		path := t.TempDir() + "/state.db"
		s := openTest(t, path, func() int64 { return 100e6 })
		if err := seed(s, 100e6); err != nil {
			t.Fatal(err)
		}
		if err := s.execute(work{run: func(tx *store.Tx) {
			tx.Exec("INSERT INTO chat VALUES('G',1,'A','private',0)")
			if void {
				s.void(tx, s.Games["G"])
			} else {
				s.save(tx, match.Timeout(s.Games["G"]))
			}
		}}); err != nil {
			t.Fatal(err)
		}
		next := openTest(t, path, func() int64 { return 200e6 })
		if err := next.Start(); err != nil {
			t.Fatal(err)
		}
		var messages, results int
		if err := next.DB.Reader.QueryRow("SELECT (SELECT count(*) FROM chat),(SELECT count(*) FROM results)").Scan(&messages, &results); err != nil || messages != 0 || void != (results == 0) {
			t.Fatal(err, messages, results)
		}
	}
}
