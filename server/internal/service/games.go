package service

import (
	"log"
	"royal100/internal/deadlines"
	"royal100/internal/match"
	"royal100/internal/rules"
	"royal100/internal/store"
)

type Outcome struct {
	ID         match.ID `json:"id"`
	GameID     string   `json:"gameId,omitempty"`
	Code       string   `json:"code"`
	Revision   int64    `json:"revision,omitempty"`
	Scope      string   `json:"scope,omitempty"`
	Limit      string   `json:"limit,omitempty"`
	Maximum    int      `json:"maximum,omitempty"`
	RetryAfter int      `json:"retryAfterMs,omitempty"`
}

func BusyOutcome(c match.Command) Outcome {
	return Outcome{ID: c.ID, GameID: c.GameID, Code: "busy", RetryAfter: 250}
}

type job struct {
	game          string
	seq, revision int64
	request       *rules.Request
	inspection    bool
	attempt       int
}

func (s *Service) save(t *store.Tx, g match.State) {
	prev := s.Games[g.ID]
	due := g.Deadline
	if g.Status == "review" {
		due = g.ReviewUntil
	}
	t.Exec(`INSERT INTO games(id,status,deadline,body) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,deadline=excluded.deadline,body=excluded.body`, g.ID, g.Status, due, store.JSON(g))
	if g.BoardRevision > 0 && (prev.BoardRevision == 0 || g.Frame != prev.Frame) {
		frame := g
		frame.Board.Legal = nil
		if prev.BoardRevision == g.BoardRevision {
			frame.Board.Record = nil
		}
		t.Exec("INSERT INTO frames VALUES(?,?,1,?)", g.ID, g.Frame, store.JSON(frame))
	}
	ended := !g.Live() && !g.Pending()
	if ended {
		deadline := prev.Deadline
		if prev.Status == "review" {
			deadline = prev.ReviewUntil
		}
		if deadline > 0 && (g.Status == "void" || g.Status == "canceled" || g.Result != nil && g.Result.Reason == "Timeout") {
			t.After(func() {
				s.MaxDeadlineDelay.Store(max(s.MaxDeadlineDelay.Load(), s.Now()-deadline))
			})
		}
		if g.Status == "finished" {
			var winner any
			if g.Result.Side != "" {
				winner = g.Player(g.Result.Side)
			}
			t.Exec("INSERT INTO results VALUES(?,?,?,?)", g.ID, t.Now, g.Result.Reason, winner)
		}
		t.Exec("DELETE FROM chat WHERE game=?", g.ID)
		if g.Status == "canceled" {
			t.Exec("DELETE FROM seats WHERE game=?", g.ID)
		}
		for _, r := range s.pending[g.ID] {
			s.complete(t, r, Outcome{ID: r.ID, GameID: g.ID, Revision: g.Revision, Code: "game_over"})
		}
	}
	t.After(func() {
		if ended {
			delete(s.Games, g.ID)
			delete(s.pending, g.ID)
		} else {
			s.Games[g.ID] = g
		}
		s.schedule(g)
		if s.Publish != nil && prev.Revision != g.Revision {
			s.Publish(prev, g)
		}
	})
}
func (s *Service) schedule(g match.State) {
	due := g.Deadline
	if g.Status == "review" {
		due = g.ReviewUntil
	} else if len(s.pending[g.ID]) > 0 || !(g.Live() || g.Pending()) {
		due = 0
	}
	if due > 0 {
		due = max(1, deadlines.Boot()+due-s.Now())
	}
	s.timer.Set(g.ID, due)
}
func (s *Service) complete(t *store.Tx, r match.Receipt, o Outcome) {
	res, err := t.Tx.Exec(`UPDATE receipts SET outcome=?,expires=? WHERE account=? AND window=? AND nonce=? AND outcome IS NULL`,
		store.JSON(o), s.expiry(t.Now, r.ID.Window), r.Account, r.ID.Window, r.ID.Nonce)
	store.Must(err)
	n, err := res.RowsAffected()
	store.Must(err)
	if n > 0 {
		t.After(func() {
			if s.Notify != nil {
				s.Notify(r.Account, o)
			}
		})
	}
}
func (s *Service) expiry(now int64, window string) int64 {
	if window == s.Window {
		return now + max(300e6, 310e6-(deadlines.Boot()-s.rotated))
	}
	return now + 300e6
}
func (s *Service) validWindow(w string) bool {
	return w == s.Window || w != "" && w == s.previous && deadlines.Boot()-s.rotated < 10e6
}
func (s *Service) retry(t *store.Tx, a string, c match.Command) (Outcome, bool) {
	o := Outcome{ID: c.ID, GameID: c.GameID}
	var input, out []byte
	if store.Found(t.QueryRow("SELECT input,outcome FROM receipts WHERE account=? AND window=? AND nonce=?", a, c.ID.Window, c.ID.Nonce).Scan(&input, &out)) {
		if string(input) != string(store.JSON(c)) {
			o.Code = "id_conflict"
		} else if out == nil {
			o.Code = "received"
		} else {
			store.Decode(out, &o)
		}
		return o, true
	}
	if !s.validWindow(c.ID.Window) {
		o.Code = "request_expired"
		return o, true
	}
	if len(store.JSON(c)) > 1024 {
		o.Code = "invalid_action"
		return o, true
	}
	return o, false
}
func (s *Service) capacity(t *store.Tx, a, game string) bool {
	lobby := game == ""
	type scope struct {
		where                string
		args                 []any
		rate, pending, limit int
	}
	scopes := []scope{{"account=? AND seq IS NULL", []any{a}, 8, 16, 0}, {"seq IS NULL", nil, 0, 0, 32768}}
	if !lobby {
		scopes = []scope{
			{"account=? AND seq IS NOT NULL", []any{a}, 8, 16, 0},
			{"game=? AND seq IS NOT NULL", []any{game}, 8, 8, 0},
			{"game=? AND account=? AND seq IS NOT NULL", []any{game, a}, 4, 4, 1244},
		}
	}
	for _, q := range scopes {
		base := "SELECT count(*) FROM receipts WHERE " + q.where
		if q.rate > 0 && (t.Count(base+" AND received>?", append(q.args, t.Now-1e6)...) >= q.rate || t.Count(base+" AND outcome IS NULL", q.args...) >= q.pending) {
			return false
		}
		if q.limit > 0 && t.Count(base, q.args...) >= q.limit {
			t.Exec("DELETE FROM receipts WHERE "+q.where+" AND expires>0 AND expires<=?", append(q.args, t.Now)...)
			if t.Count(base, q.args...) >= q.limit {
				return false
			}
		}
	}
	return true
}

// Receive is called under the writer lock after checking the original session.
func (s *Service) Receive(t *store.Tx, a, session string, c match.Command) Outcome {
	o, found := s.retry(t, a, c)
	if found {
		return o
	}
	g := s.Games[c.GameID]
	if !g.Live() || !g.Seated(a) {
		o.Code = "not_seated"
		return o
	}
	if !s.capacity(t, a, g.ID) {
		return BusyOutcome(c)
	}
	g.Through++
	r := match.Receipt{Command: c, Account: a, Session: session, ReceivedAt: t.Now, Sequence: g.Through, Observed: g.BoardRevision}
	t.Exec("INSERT INTO receipts(account,window,nonce,session,game,seq,received,input,observed) VALUES(?,?,?,?,?,?,?,?,?)",
		a, c.ID.Window, c.ID.Nonce, session, g.ID, r.Sequence, t.Now, store.JSON(c), r.Observed)
	t.After(func() { s.pending[g.ID] = append(s.pending[g.ID], r) })
	s.save(t, g)
	t.After(func() { s.dispatch(g.ID) })
	o.Code = "received"
	return o
}
func (s *Service) head(id string) (job, bool) {
	g := s.Games[id]
	if !g.Live() || len(s.pending[id]) == 0 || g.Status == "review" && s.recovering == 0 {
		return job{}, false
	}
	r := s.pending[id][0]
	return job{game: id, seq: r.Sequence, revision: g.BoardRevision, attempt: r.Attempts, request: match.Prepare(g, r).Request}, true
}
func (s *Service) dispatch(id string) {
	if s.active[id] || s.recovering != 0 {
		return
	}
	if j, ok := s.head(id); ok {
		s.active[id] = true
		s.jobs <- j
	}
}
func (s *Service) validate() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case j := <-s.jobs:
			var reply rules.Reply
			var err error
			if j.request != nil {
				reply, err = s.Workers.Call(s.ctx, *j.request)
			}
			if s.ctx.Err() != nil {
				return
			}
			if s.Write(Durable, func(t *store.Tx) { s.resolve(t, j, reply, err) }) != nil {
				return
			}
		}
	}
}
func (s *Service) resolve(t *store.Tx, j job, reply rules.Reply, err error) {
	id := j.game
	// Dispatch only after the head, its attempt count and the board have
	// all been installed. Otherwise a second worker can repeat the old head.
	defer t.After(func() { delete(s.active, id); s.dispatch(id) })
	g := s.Games[id]
	if !g.Live() || g.BoardRevision != j.revision {
		return
	}
	if g.ReviewUntil != 0 && t.Now >= g.ReviewUntil {
		s.void(t, g)
		return
	}
	var r match.Receipt
	if !j.inspection {
		if len(s.pending[id]) == 0 {
			return
		}
		r = s.pending[id][0]
		if j.seq != r.Sequence || r.Attempts != j.attempt {
			return
		}
	}
	if err != nil {
		log.Printf("validation game=%s sequence=%d attempt=%d: %v", id, j.seq, j.attempt+1, err)
		if j.inspection {
			g.Failures++
		} else {
			r.Attempts++
			t.Exec("UPDATE receipts SET attempts=? WHERE game=? AND seq=?", r.Attempts, id, r.Sequence)
			t.After(func() { s.pending[id][0] = r })
		}
		if j.attempt+1 >= 3 && g.Status != "review" {
			g.Status = "review"
			g.Revision++
			g.ReviewUntil = t.Now + 900e6
		}
		s.save(t, g)
		return
	}
	if j.inspection {
		g.Failures = 0
		g.Board.Legal = reply.State.Legal
		if reply.State.Result != nil {
			g = match.End(g, *reply.State.Result)
		} else if g.Status == "review" && len(s.pending[id]) == 0 {
			g.Status = "playing"
			g.ReviewUntil = 0
			g.Revision++
		}
		s.save(t, g)
		return
	}
	if g.Status == "review" {
		g.Status = "playing"
		g.ReviewUntil = 0
		g.Revision++
	}
	result := match.Resolve(g, r, reply, t.Now, g.Through)
	g = result.Next
	code := result.Code
	if code == "" {
		code = "ok"
	}
	s.complete(t, r, Outcome{ID: r.ID, GameID: id, Revision: g.Revision, Code: code})
	t.After(func() { s.pending[id] = s.pending[id][1:] })
	s.save(t, g)
}
func (s *Service) void(t *store.Tx, g match.State) {
	s.save(t, match.End(g, rules.Result{State: "Void", Reason: "Validation failed"}))
}
func (s *Service) expire(t *store.Tx, g match.State) bool {
	if g.Status == "review" {
		if t.Now >= g.ReviewUntil {
			s.void(t, g)
			return true
		}
	} else if g.Deadline <= t.Now && len(s.pending[g.ID]) == 0 {
		if g.Pending() {
			g.Status = "canceled"
			g.Revision++
			s.save(t, g)
		} else if g.Live() {
			s.save(t, match.Timeout(g))
		}
		return true
	}
	return false
}
func (s *Service) cleanup(t *store.Tx) {
	for _, table := range []string{"receipts", "sessions", "session_attempts"} {
		t.Exec("DELETE FROM "+table+" WHERE rowid IN (SELECT rowid FROM "+table+" WHERE expires>0 AND expires<=? LIMIT 512)", t.Now)
	}
}
func (s *Service) alarm() {
	for _, id := range s.timer.Due(deadlines.Boot()) {
		if err := s.execute(work{run: func(t *store.Tx) {
			switch id {
			case "cleanup":
				s.cleanup(t)
				s.timer.Set(id, deadlines.Boot()+60e6)
			case "rotate":
				t.After(func() {
					s.previous = s.Window
					s.Window = Token(16)
					s.rotated = deadlines.Boot()
					s.timer.Set(id, s.rotated+300e6)
					if s.Rotate != nil {
						s.Rotate()
					}
				})
			default:
				if g, ok := s.Games[id]; ok && !s.expire(t, g) {
					s.schedule(g)
				}
			}
		}}); err != nil {
			return
		}
	}
	s.timer.Arm()
}
