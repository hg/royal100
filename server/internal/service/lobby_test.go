package service

import (
	"royal100/internal/match"
	"royal100/internal/store"
	"strings"
	"sync"
	"testing"
	"time"
)

func guest(t *testing.T, s *Service, a Session, op string) Session {
	id := Token(16)
	digest := Digest(Token(32))
	var code string
	if err := s.Write(Shared, func(tx *store.Tx) { code = Prepare(tx, a, op, id, digest) }); err != nil || code != "" {
		t.Fatal(err, code)
	}
	input := Auth{Attempt: id, Password: "a long password"}
	if _, code := s.Activate(a, input, "missing", "net"); code == "" {
		t.Fatal("no cookie")
	}
	next, code := s.Activate(a, input, digest, "net")
	if code != "" {
		t.Fatal(code)
	}
	if _, code := s.Activate(a, input, digest, "net"); code == "" {
		t.Fatal("used twice")
	}
	return next
}
func TestLobby(t *testing.T) {
	s := openTest(t, t.TempDir()+"/db", nil)
	started := make(chan match.State, 2)
	s.Publish = func(_, g match.State) {
		if g.Status == "playing" {
			started <- g
		}
	}
	if err := s.Start(); err != nil {
		t.Fatal(err)
	}
	a, b, c := guest(t, s, Session{}, "guest"), guest(t, s, Session{}, "guest"), guest(t, s, Session{}, "guest")
	next := guest(t, s, a, "register")
	if next.Account != a.Account || a.Generation == next.Generation || !next.Registered {
		t.Fatal("registration changed account")
	}
	lobby := func(a Session, cmd match.Command) Outcome {
		var o Outcome
		if err := s.Write(Shared, func(tx *store.Tx) { o = s.Lobby(tx, a, cmd) }); err != nil {
			t.Error(err)
		}
		return o
	}
	id := func() match.ID { return match.ID{Window: s.Window, Nonce: Token(16)} }
	create := match.Command{Kind: "create", ID: id(), Settings: &match.Settings{Preset: "10+10", Variant: "standard", Color: "black", Opponent: strings.ToLower(b.Alias)}}
	if lobby(a, create).Code != "session_changed" {
		t.Fatal("old session active")
	}
	a = next
	o := lobby(a, create)
	if o.Code != "ok" || lobby(a, create) != o {
		t.Fatal(o)
	}
	join := match.Command{Kind: "join", ID: id(), GameID: o.GameID}
	if lobby(b, join).Code != "not_eligible" {
		t.Fatal("creator absent")
	}
	for _, player := range []Session{a, b} {
		if err := s.Write(Shared, func(tx *store.Tx) { s.Switch(tx, nil, player.Generation, Membership{player.Account, o.GameID}) }); err != nil {
			t.Fatal(err)
		}
	}
	if lobby(b, join).Code != "not_eligible" || lobby(c, join).Code != "not_eligible" {
		t.Fatal("retry/whitelist")
	}
	join.ID = id()
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			if r := lobby(b, join); r.Code != "ok" {
				t.Error(r)
			}
		})
	}
	wg.Wait()
	select {
	case g := <-started:
		if g.White != b.Account || g.Black != a.Account || g.BoardRevision != 1 {
			t.Fatal(g)
		}
	case <-time.After(time.Second):
		t.Fatal("missing start")
	}
	if lobby(b, join).Code != "ok" {
		t.Fatal("lost result")
	}
	var frames int
	if err := s.DB.Reader.QueryRow("SELECT count(*) FROM frames").Scan(&frames); err != nil || frames != 1 {
		t.Fatal(frames, err)
	}
	for range 4 {
		create.ID = id()
		if lobby(a, create).Code != "ok" {
			t.Fatal("limit early")
		}
	}
	create.ID = id()
	if o := lobby(a, create); o.Code != "game_limit" || o.Scope != "account" {
		t.Fatal(o)
	}
}
func TestRank(t *testing.T) {
	for range 100 {
		r := rank(random)
		if strings.Index(r, "r") >= strings.Index(r, "k") || strings.LastIndex(r, "r") <= strings.Index(r, "k") ||
			strings.Index(r, "b")%2 == strings.LastIndex(r, "b")%2 || strings.Index(r, "s")%2 == 0 || strings.Index(r, "q")%2 == 0 {
			t.Fatal(r)
		}
	}
}
