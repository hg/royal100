package service

import (
	"crypto/rand"
	"math/big"
	"royal100/internal/match"
	"royal100/internal/rules"
	"royal100/internal/store"
	"strings"
	"time"
)

type Membership struct{ Account, Game string }

func (s *Service) Present(id, a string) bool {
	if a == "" {
		return false
	}
	for _, m := range s.Views {
		if m.Game == id && m.Account == a {
			return true
		}
	}
	return false
}
func (s *Service) Seated(a string) bool {
	for _, g := range s.Games {
		if g.Seated(a) {
			return true
		}
	}
	return false
}
func (s *Service) Availability(a string, create bool) Outcome {
	var mine, pending, host int
	for _, g := range s.Games {
		if g.Pending() {
			host++
		}
		if g.Seated(a) {
			mine++
			if g.Pending() {
				pending++
			}
		}
	}
	for _, c := range []struct {
		scope, kind string
		n, max      int
	}{{"account", "pending", pending, 4}, {"account", "unfinished", mine, 32}, {"host", "pending", host, 32}, {"host", "unfinished", len(s.Games), 256}} {
		if c.n >= c.max && (create || c.scope == "account") {
			return Outcome{Code: "game_limit", Scope: c.scope, Limit: c.kind, Maximum: c.max}
		}
	}
	return Outcome{}
}
func (s *Service) Lobby(t *store.Tx, a Session, c match.Command) Outcome {
	if a.Account == "" || !a.Valid(t) {
		return Outcome{ID: c.ID, Code: "session_changed"}
	}
	o, found := s.retry(t, a.Account, c)
	if found {
		return o
	}
	if !s.capacity(t, a.Account, "") {
		return BusyOutcome(c)
	}
	o = s.lobby(t, a, c)
	o.ID = c.ID
	if o.GameID == "" {
		o.GameID = c.GameID
	}
	t.Exec("INSERT INTO receipts(account,window,nonce,session,game,received,input,observed,outcome,expires) VALUES(?,?,?,?,?,?,?,?,?,?)",
		a.Account, c.ID.Window, c.ID.Nonce, a.Generation, o.GameID, t.Now, store.JSON(c), 0, store.JSON(o), s.expiry(t.Now, c.ID.Window))
	return o
}
func (s *Service) lobby(t *store.Tx, a Session, c match.Command) Outcome {
	g := s.Games[c.GameID]
	if c.Kind != "create" && (!g.Pending() || s.expire(t, g)) {
		return Outcome{Code: "unavailable"}
	}
	switch c.Kind {
	case "create":
		if c.Settings == nil {
			return Outcome{Code: "invalid_settings"}
		}
		cfg := *c.Settings
		if _, ok := match.Presets[cfg.Preset]; !ok || cfg.Variant != "standard" && cfg.Variant != "960" || cfg.Color != "white" && cfg.Color != "black" && cfg.Color != "random" {
			return Outcome{Code: "invalid_settings"}
		}
		if limit := s.Availability(a.Account, true); limit.Code != "" {
			return limit
		}
		g = match.State{ID: Token(16), Creator: a.Account, Status: "open", Revision: 1, Settings: cfg, Deadline: t.Now + 300e6}
		g.Settings.Opponent = ""
		if opponent := Canonical(cfg.Opponent); opponent != "" {
			if !store.Found(t.QueryRow("SELECT id,alias FROM accounts WHERE upper(alias)=?", opponent).Scan(&g.Whitelist, &g.Settings.Opponent)) || g.Whitelist == g.Creator {
				return Outcome{Code: "invalid_opponent"}
			}
		}
	case "join":
		if g.Status != "open" || a.Account == g.Creator || g.Whitelist != "" && g.Whitelist != a.Account || !s.Present(g.ID, g.Creator) {
			return Outcome{Code: "not_eligible"}
		}
		if limit := s.Availability(a.Account, false); limit.Code != "" {
			return limit
		}
		g.Guest = a.Account
		g.Status = "waiting"
		g.Deadline = t.Now + 60e6
		g.Revision++
	case "cancel":
		if !g.Seated(a.Account) {
			return Outcome{Code: "not_seated"}
		}
		g.Status = "canceled"
		g.Revision++
	default:
		return Outcome{Code: "invalid_action"}
	}
	t.After(func() { s.Aliases[a.Account] = a.Alias })
	s.save(t, g)
	if g.Pending() {
		seat := 1
		if g.Guest != "" {
			seat = 2
		}
		t.Exec("INSERT INTO seats VALUES(?,?,?,NULL)", g.ID, seat, a.Account)
		t.After(func() { s.tryStart(g.ID) })
	}
	return Outcome{Code: "ok", GameID: g.ID, Revision: g.Revision}
}

// Stage one membership delta for a switch, revocation or replacement. The
// caller stages the socket change in this transaction too.
func (s *Service) Switch(t *store.Tx, remove []string, instance string, target Membership) bool {
	if target.Game != "" {
		g, ok := s.Games[target.Game]
		if !ok || g.Pending() && s.expire(t, g) {
			return false
		}
	}
	affected := map[string]bool{}
	for _, id := range remove {
		m := s.Views[id]
		if g := s.Games[m.Game]; g.Seated(m.Account) {
			affected[m.Game] = true
		}
	}
	if s.Games[target.Game].Seated(target.Account) {
		affected[target.Game] = true
	}
	t.After(func() {
		for _, id := range remove {
			delete(s.Views, id)
		}
		if instance != "" {
			s.Views[instance] = target
		}
	})
	for id := range affected {
		g := s.Games[id]
		if g.Status == "playing" && s.PublishPresence != nil {
			for _, account := range []string{g.Creator, g.Guest} {
				before := s.Present(id, account)
				t.After(func() {
					if s.Present(id, account) != before {
						s.PublishPresence(g, account)
					}
				})
			}
		}
		if !g.Pending() || s.expire(t, g) {
			continue
		}
		if g.Status == "open" {
			present := target.Game == id && target.Account == g.Creator
			for instance, m := range s.Views {
				if m != (Membership{g.Creator, id}) {
					continue
				}
				removed := false
				for _, r := range remove {
					if instance == r {
						removed = true
					}
				}
				if !removed {
					present = true
				}
			}
			if present != s.Present(id, g.Creator) {
				g.Revision++
			}
			if present || s.Present(id, g.Creator) {
				g.Deadline = t.Now + 300e6
				s.save(t, g)
			}
		}
		t.After(func() { s.tryStart(id) })
	}
	return true
}
func random(n int) int {
	v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
	store.Must(err)
	return int(v.Int64())
}
func rank(draw func(int) int) string {
	for {
		var row [10]byte
		k := draw(8) + 1
		row[k] = 'k'
		row[draw(k)] = 'r'
		row[k+1+draw(9-k)] = 'r'
		var even, odd []int
		for i, c := range row {
			if c == 0 {
				if i%2 == 0 {
					even = append(even, i)
				} else {
					odd = append(odd, i)
				}
			}
		}
		if len(odd) < 3 {
			continue
		}
		place := func(files []int, c byte) []int {
			i := draw(len(files))
			row[files[i]] = c
			return append(files[:i], files[i+1:]...)
		}
		even = place(even, 'b')
		odd = place(odd, 'b')
		odd = place(odd, 's')
		odd = place(odd, 'q')
		free := append(even, odd...)
		for _, c := range []byte("ntn") {
			free = place(free, c)
		}
		return string(row[:])
	}
}
func (s *Service) ready(g match.State) bool {
	return g.Status == "waiting" && s.Present(g.ID, g.Creator) && s.Present(g.ID, g.Guest)
}
func (s *Service) tryStart(id string) {
	g := s.Games[id]
	if !s.ready(g) || s.starting[id] {
		return
	}
	s.starting[id] = true
	s.wg.Go(func() {
		fen := rules.Start
		if g.Settings.Variant == "960" {
			fen = rank(random) + "/pppppppppp/55/55/55/55/55/55/PPPPPPPPPP/" + strings.ToUpper(rank(random)) + " w KQkq Ss - 0 1"
		}
		white := g.Creator
		if g.Settings.Color == "black" || g.Settings.Color == "random" && random(2) == 1 {
			white = g.Guest
		}
		reply, err := s.Workers.Call(s.ctx, rules.Request{Position: rules.Position{Fen: fen}})
		if err != nil {
			select {
			case <-s.ctx.Done():
				return
			case <-time.After(time.Second):
			}
		}
		if s.ctx.Err() != nil {
			return
		}
		s.Write(Durable, func(t *store.Tx) {
			t.After(func() { delete(s.starting, id) })
			current := s.Games[id]
			if !s.ready(current) || s.expire(t, current) {
				return
			}
			if err != nil || reply.Code != "" {
				t.After(func() { s.tryStart(id) })
				return
			}
			started := match.Start(current, reply.State, white, t.Now)
			t.Exec(`UPDATE seats SET color=CASE WHEN account=? THEN 'white' ELSE 'black' END WHERE game=?`, white, id)
			s.save(t, started)
		})
	})
}
