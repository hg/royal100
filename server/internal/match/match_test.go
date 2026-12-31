package match

import (
	"context"
	"os"
	"reflect"
	"royal100/internal/rules"
	"testing"
)

func game() State {
	return Start(State{ID: "G", Creator: "A", Guest: "B", Settings: Settings{Preset: "10+10"}}, rules.State{Turn: "white", Legal: []string{"a2a3"}}, "A", 0)
}
func TestOrdering(t *testing.T) {
	g := game()
	r := Receipt{Account: "A", Sequence: 1, ReceivedAt: 4 * Second, Observed: 1, Command: Command{BoardRevision: 1, Kind: "move", From: "a2", To: "a3", OfferDraw: true}}
	for _, tc := range []struct {
		at   int64
		code string
	}{{g.Deadline - 1, ""}, {g.Deadline, "timeout"}} {
		q := r
		q.ReceivedAt = tc.at
		if Prepare(g, q).Code != tc.code {
			t.Fatal(tc)
		}
	}
	q := r
	q.To = "a9"
	if !reflect.DeepEqual(Prepare(g, q).Next, g) {
		t.Fatal("rejection changed position")
	}
	g = Resolve(g, r, rules.Reply{State: rules.State{Turn: "black"}}, 3604*Second, 2).Next
	if g.Remaining != [2]int64{606 * Second, 600 * Second} || g.Deadline != 4204*Second || g.Offer == nil {
		t.Fatal(g)
	}
	r.Sequence = 2
	r.Account = "B"
	r.ReceivedAt = g.Deadline + 1
	if Prepare(g, r).Code != "early" {
		t.Fatal("guessed revision")
	}
	r.Kind = "resign"
	end := Prepare(g, r).Next
	if end.Result.Side != "white" || end.Deadline != 0 || end.Offer != nil || end.Remaining != g.Remaining {
		t.Fatal(end)
	}
	r.Kind = "acceptDraw"
	r.OfferID = g.Offer.ID
	if Prepare(g, r).Next.Result.Reason != "Agreement" {
		t.Fatal("draw")
	}
}
func TestWorkers(t *testing.T) {
	path := "../../../engine/royal100"
	if _, err := os.Stat(path); err != nil {
		t.Skip("make -C engine worker")
	}
	if p, err := rules.Open(path, "wrong", 5e9); err == nil {
		p.Close()
		t.Fatal("build mismatch accepted")
	}
	p, err := rules.Open(path, "local", 5e9)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	call := func(pos rules.Position, a string) rules.Reply {
		v, e := p.Call(context.Background(), rules.Request{Position: pos, Action: a})
		if e != nil || v.Code != "" {
			t.Fatal(e, v.Code)
		}
		return v
	}
	for _, choice := range []string{"accept", "decline"} {
		fen := "9k/s9/9q/55/55/55/55/55/9R/3K4R1 w - s - 0 1"
		g := Start(State{Creator: "A", Guest: "B", Settings: Settings{Preset: "correspondence"}}, call(rules.Position{Fen: fen}, "").State, "A", 0)
		if g.Deadline/1000 <= 1<<31 {
			t.Fatal("correspondence overflow")
		}
		for i, c := range []Command{{Kind: "move", BoardRevision: 1, From: "j2", To: "j8", OfferDraw: true}, {Kind: "coronation", BoardRevision: 2, Choice: choice}} {
			r := Receipt{Command: c, Account: g.Player(g.Board.Turn), Sequence: int64(i + 1), Observed: g.BoardRevision, ReceivedAt: g.Deadline - 1}
			req := Prepare(g, r).Request
			g = Resolve(g, r, call(req.Position, req.Action), r.ReceivedAt+Second, r.Sequence).Next
			if g.Remaining[0] != 1+86400*Second || g.Frame != r.Sequence {
				t.Fatal(g)
			}
			if i == 0 && (g.Board.Pending == nil || g.Result != nil) {
				t.Fatal(g)
			}
		}
		if g.Remaining[1] != 1 || choice == "accept" && (g.Offer == nil || g.Board.Legal[0] != "a9j9") || choice == "decline" && g.Result.Reason != "Mate" {
			t.Fatal(g)
		}
	}
	for fen, reason := range map[string]string{
		"9k/55/55/55/55/55/55/1q8/55/K9 w - - - 100 1":  "Stalemate",
		"n8k/55/55/55/55/55/55/55/1N8/K9 w - - - 100 1": "FiftyMoves",
	} {
		if call(rules.Position{Fen: fen}, "").State.Result.Reason != reason {
			t.Fatal(reason)
		}
	}
	board := call(rules.Position{Fen: "55/55/55/55/55/55/6Nn1k/7K2/55/55 w - - - 2 112"}, "").State
	g := Start(State{Creator: "A", Guest: "B", Settings: Settings{Preset: "10+10"}}, board, "A", 0)
	r := Receipt{Account: "A", Sequence: 1, ReceivedAt: Second, Observed: 1,
		Command: Command{Kind: "move", BoardRevision: 1, From: "h3", To: "h4"}}
	req := Prepare(g, r).Request
	if req == nil {
		t.Fatal("last capture must be legal")
	}
	g = Resolve(g, r, call(req.Position, req.Action), r.ReceivedAt, r.Sequence).Next
	if g.Status != "finished" || g.Deadline != 0 ||
		g.Result == nil || *g.Result != (rules.Result{State: "Draw", Reason: "InsufficientMaterial"}) || len(g.Board.Legal) != 0 {
		t.Fatal(g)
	}
}
