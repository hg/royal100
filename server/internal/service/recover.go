package service

import (
	"royal100/internal/match"
	"royal100/internal/rules"
	"royal100/internal/store"
)

func (s *Service) recoverGames() error {
	s.recovering = s.Now()
	defer func() { s.recovering = 0 }()
	if err := s.execute(work{run: func(t *store.Tx) {
		s.cleanup(t)
		aliases, e := t.Query("SELECT DISTINCT accounts.id,alias FROM accounts JOIN seats ON account=accounts.id JOIN games ON game=games.id WHERE games.status IN ('open','waiting','playing','review')")
		store.Must(e)
		for aliases.Next() {
			var id, alias string
			store.Must(aliases.Scan(&id, &alias))
			s.Aliases[id] = alias
		}
		store.Must(aliases.Err())
		aliases.Close()
		rows, err := t.Query("SELECT body FROM games WHERE status IN ('open','waiting','playing','review')")
		store.Must(err)
		for rows.Next() {
			var b []byte
			var g match.State
			store.Must(rows.Scan(&b))
			store.Decode(b, &g)
			s.Games[g.ID] = g
		}
		store.Must(rows.Err())
		rows.Close()
		rows, err = t.Query("SELECT input,account,session,received,seq,observed,attempts FROM receipts WHERE outcome IS NULL ORDER BY game,seq")
		store.Must(err)
		for rows.Next() {
			var r match.Receipt
			var b []byte
			store.Must(rows.Scan(&b, &r.Account, &r.Session, &r.ReceivedAt, &r.Sequence, &r.Observed, &r.Attempts))
			store.Decode(b, &r.Command)
			s.pending[r.GameID] = append(s.pending[r.GameID], r)
		}
		store.Must(rows.Err())
		rows.Close()
	}}); err != nil {
		return err
	}
	for id, initial := range s.Games {
		if initial.Pending() || initial.Status == "review" && initial.ReviewUntil <= s.recovering {
			if err := s.execute(work{run: func(t *store.Tx) {
				if !s.expire(t, initial) {
					s.schedule(initial)
				}
			}}); err != nil {
				return err
			}
			continue
		}
		inspection := true
		for {
			g := s.Games[id]
			if !g.Live() {
				break
			}
			j, ok := s.head(id)
			if inspection {
				j = job{game: id, inspection: true, request: &rules.Request{Position: g.Board.Position}, attempt: g.Failures, revision: g.BoardRevision}
			} else if !ok {
				break
			}
			var reply rules.Reply
			var err error
			if j.request != nil {
				reply, err = s.Workers.Call(s.ctx, *j.request)
			}
			if e := s.execute(work{run: func(t *store.Tx) { s.resolve(t, j, reply, err) }}); e != nil {
				return e
			}
			if err != nil && s.Games[id].Status == "review" {
				break
			}
			if err == nil {
				inspection = false
			}
		}
		if g, ok := s.Games[id]; ok {
			if err := s.execute(work{run: func(t *store.Tx) {
				if g.Status == "playing" && g.BoardRevision == initial.BoardRevision && g.StartedAt > s.recovering {
					g.Deadline -= g.StartedAt - s.recovering
					g.StartedAt = s.recovering
				}
				if !s.expire(t, g) {
					s.save(t, g)
				}
			}}); err != nil {
				return err
			}
		}
	}
	return nil
}
