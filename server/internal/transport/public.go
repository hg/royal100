package transport

import (
	"database/sql"
	"net/http"
	"royal100/internal/match"
	"royal100/internal/service"
	"royal100/internal/store"
	"strconv"
	"strings"
)

func summary(g match.State, names map[string]string, now int64) object {
	o := object{"id": g.ID, "status": g.Status, "revision": g.Revision, "boardRevision": g.BoardRevision,
		"settings": g.Settings, "creator": names[g.Creator], "guest": names[g.Guest], "white": names[g.White], "black": names[g.Black],
		"turn": g.Board.Turn, "pending": g.Board.Pending != nil, "result": g.Result, "frame": g.Frame, "serverTime": now / 1000,
		"remaining": [2]int64{g.Remaining[0] / 1000, g.Remaining[1] / 1000}, "deadline": g.Deadline / 1000}
	return o
}
func board(g match.State, names map[string]string, now int64, account string) object {
	o := summary(g, names, now)
	if g.BoardRevision > 0 {
		b := g.Board
		if account == "" || g.Status != "playing" || g.Player(b.Turn) != account {
			b.Legal = nil
		}
		o["board"] = b
		o["offer"] = g.Offer
	}
	return o
}
func (h *Server) names(id string) (map[string]string, error) {
	rows, err := h.S.DB.Reader.Query("SELECT id,alias FROM accounts JOIN seats ON account=id WHERE game=?", id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	m := map[string]string{}
	for rows.Next() {
		var a, b string
		if err = rows.Scan(&a, &b); err != nil {
			return nil, err
		}
		m[a] = b
	}
	return m, rows.Err()
}
func (h *Server) game(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	db := h.S.DB.Reader
	var data []byte
	err := db.QueryRow("SELECT body FROM games WHERE id=? AND status!='canceled'", id).Scan(&data)
	if err == sql.ErrNoRows {
		fail(w, 404, "unavailable")
		return
	}
	names, e := h.names(id)
	if err != nil || e != nil {
		fail(w, 503, "storage")
		return
	}
	var g match.State
	store.Decode(data, &g)
	now := h.S.Now()
	response := object{"game": board(g, names, now, "")}
	after, through := int64(-1), g.Frame
	if strings.HasSuffix(r.URL.Path, "/frames") {
		after, err = strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
		through, e = strconv.ParseInt(r.URL.Query().Get("through"), 10, 64)
		if e != nil || err != nil || after < -1 || through > g.Frame || through < after {
			fail(w, 400, "invalid_cursor")
			return
		}
	}
	rows, err := db.Query("SELECT version,body FROM frames WHERE game=? AND number>? AND number<=? ORDER BY number LIMIT 50", id, after, through)
	if err != nil {
		fail(w, 503, "storage")
		return
	}
	defer rows.Close()
	frames := []object{}
	for rows.Next() {
		var version int
		var frame match.State
		if rows.Scan(&version, &data) != nil || version != 1 {
			fail(w, 503, "unknown_frame")
			return
		}
		store.Decode(data, &frame)
		frames = append(frames, board(frame, names, frame.StartedAt, ""))
	}
	if rows.Err() != nil {
		fail(w, 503, "storage")
		return
	}
	response["frames"] = frames
	reply(w, 200, response)
}
func (h *Server) archive(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	stmt := `SELECT game,finished,body FROM results JOIN games ON id=game WHERE 1`
	args := []any{}
	if alias := service.Canonical(q.Get("alias")); alias != "" {
		stmt += ` AND game IN (SELECT game FROM seats WHERE account=(SELECT id FROM accounts WHERE upper(alias)=?))`
		args = append(args, alias)
	}
	if key := q.Get("before"); key != "" {
		ts, id, ok := strings.Cut(key, ".")
		stamp, err := strconv.ParseInt(ts, 10, 64)
		if !ok || err != nil {
			fail(w, 400, "invalid_cursor")
			return
		}
		stmt += ` AND (finished,game)<(?,?)`
		args = append(args, stamp, id)
	}
	rows, err := h.S.DB.Reader.Query(stmt+" ORDER BY finished DESC,game DESC LIMIT 21", args...)
	if err != nil {
		fail(w, 503, "storage")
		return
	}
	var states []match.State
	var times []int64
	for rows.Next() {
		var id string
		var at int64
		var b []byte
		var g match.State
		if err = rows.Scan(&id, &at, &b); err != nil {
			break
		}
		store.Decode(b, &g)
		states = append(states, g)
		times = append(times, at)
	}
	rows.Close()
	if err != nil || rows.Err() != nil {
		fail(w, 503, "storage")
		return
	}
	items := []object{}
	cursor := ""
	for i, g := range states {
		if i == 20 {
			cursor = strconv.FormatInt(times[i-1], 10) + "." + states[i-1].ID
			break
		}
		names, err := h.names(g.ID)
		if err != nil {
			fail(w, 503, "storage")
			return
		}
		item := summary(g, names, h.S.Now())
		item["finishedAt"] = times[i] / 1000
		items = append(items, item)
	}
	reply(w, 200, object{"games": items, "before": cursor})
}
