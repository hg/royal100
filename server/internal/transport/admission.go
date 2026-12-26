package transport

import (
	"bytes"
	"encoding/json"
	"errors"
	"github.com/gorilla/websocket"
	"net/http"
	"regexp"
	"royal100/internal/service"
	"royal100/internal/store"
	"slices"
	"strings"
	"time"
)

var opaque = regexp.MustCompile(`^[A-Za-z0-9_-]{22}$`)

const safe = 1<<53 - 1

type view struct {
	Generation int64  `json:"generation"`
	Game       string `json:"gameId"`
}

func (v *view) UnmarshalJSON(b []byte) error {
	var wire struct {
		Generation *int64          `json:"generation"`
		Game       json.RawMessage `json:"gameId"`
	}
	if !decode(bytes.NewReader(b), &wire) || wire.Generation == nil || *wire.Generation < 0 || *wire.Generation > safe || len(wire.Game) == 0 {
		return errors.New("invalid view")
	}
	v.Generation = *wire.Generation
	if string(wire.Game) != "null" && (json.Unmarshal(wire.Game, &v.Game) != nil || !opaque.MatchString(v.Game)) {
		return errors.New("invalid game")
	}
	return nil
}
func (v view) MarshalJSON() ([]byte, error) {
	var game any
	if v.Game != "" {
		game = v.Game
	}
	return json.Marshal(object{"generation": v.Generation, "gameId": game})
}

type admission struct {
	View     *view    `json:"view"`
	Handles  []string `json:"handles"`
	Takeover bool     `json:"takeOver"`
}
type slot struct {
	id, account, net, handle string
	reserved                 bool
	current                  *client
	pending                  *ticket
}
type ticket struct {
	key, net, handle string
	slot             *slot
	incumbent        *client
	target           view
	user             service.Session
	until            time.Time
}

func (h *Server) drop(t *ticket) {
	if t == nil {
		return
	}
	delete(h.tickets, t.key)
	if t.slot.pending == t {
		t.slot.pending = nil
		if t.slot.current == nil {
			delete(h.slots, t.slot.id)
		}
	}
}
func (h *Server) counts(a, network string) (host, local, mine int, reserved *slot) {
	for _, s := range h.slots {
		if a != "" && s.account == a {
			mine++
			if s.reserved {
				reserved = s
			}
		}
		if !s.reserved {
			host++
			if s.net == network || s.pending != nil && s.pending.net == network {
				local++
			}
		}
	}
	return
}
func (h *Server) reserve(a service.Session, net string, input admission) (int, object) {
	now := time.Now()
	for _, s := range h.slots {
		if s.pending != nil && now.After(s.pending.until) {
			h.drop(s.pending)
		}
	}
	host, local, mine, reserved := h.counts(a.Account, net)
	seated := h.S.Seated(a.Account)
	refuse := func(status int, code string) (int, object) {
		return status, object{"code": code, "canTakeOver": reserved != nil && reserved.current != nil}
	}
	var selected *slot
	if len(input.Handles) > 0 {
		for _, s := range h.slots {
			if s.current != nil && s.current.user.Generation == a.Generation && s.handle != "" && slices.Contains(input.Handles, s.handle) {
				selected = s
				break
			}
		}
		if selected == nil {
			return refuse(409, "stale_handle")
		}
	} else if input.Takeover {
		if !seated || reserved == nil || reserved.current == nil {
			return refuse(409, "stale_handle")
		}
		selected = reserved
	}
	useReserved := selected != nil && selected.reserved || selected == nil && seated && reserved == nil
	if useReserved {
		if !h.allow("seat:"+a.Account, 12) {
			return refuse(429, "rate_limit")
		}
	} else {
		if !h.allow("ws:"+net, 60) {
			return refuse(429, "rate_limit")
		}
		if selected == nil && host >= 96 {
			return refuse(503, "host_full")
		}
		if local >= 32 && (selected == nil || selected.net != net && (selected.pending == nil || selected.pending.net != net)) {
			return refuse(429, "network_full")
		}
	}
	if selected == nil {
		if mine >= 8 {
			return refuse(429, "account_full")
		}
		selected = &slot{id: service.Token(16), account: a.Account, net: net, reserved: useReserved}
	}
	h.drop(selected.pending)
	h.slots[selected.id] = selected
	t := &ticket{key: service.Token(32), net: net, slot: selected, user: a, target: *input.View, incumbent: selected.current, until: now.Add(10 * time.Second)}
	response := object{"ticket": t.key}
	if a.Account != "" {
		t.handle = service.Token(32)
		response["proposed"] = t.handle
		if selected.handle != "" && !input.Takeover {
			response["matched"] = selected.handle
		}
	}
	selected.pending = t
	h.tickets[t.key] = t
	return 200, response
}
func (h *Server) admit(w http.ResponseWriter, r *http.Request) {
	var input admission
	if !decode(r.Body, &input) || input.View == nil || len(input.Handles) > 2 || input.Takeover && len(input.Handles) > 0 {
		fail(w, 400, "invalid_request")
		return
	}
	var status int
	var body object
	ds, _ := cookies(r)
	err := h.S.Write(service.Shared, func(tx *store.Tx) {
		a, e := service.Lookup(tx, tx.Now, ds)
		store.Must(e)
		if id := input.View.Game; id != "" && h.S.Games[id].ID == "" {
			status = 409
			body = object{"code": "refresh_game"}
			return
		}
		tx.After(func() { status, body = h.reserve(a, network(r), input) })
	})
	if err != nil {
		fail(w, 503, err.Error())
		return
	}
	if status == 429 || status == 503 {
		w.Header().Set("Retry-After", "5")
	}
	reply(w, status, body)
}
func (h *Server) upgrade(w http.ResponseWriter, r *http.Request) {
	protocols := websocket.Subprotocols(r)
	if len(protocols) != 2 || protocols[0] != "royal100" || !strings.HasPrefix(protocols[1], "ticket.") {
		fail(w, 409, "reload_required")
		return
	}
	var ticket *ticket
	ds, _ := cookies(r)
	err := h.S.Write(service.Shared, func(tx *store.Tx) {
		t := h.tickets[strings.TrimPrefix(protocols[1], "ticket.")]
		a, e := service.Lookup(tx, tx.Now, ds)
		store.Must(e)
		if t == nil || t.net != network(r) || t.user.Generation != a.Generation || !time.Now().Before(t.until) {
			return
		}
		ticket = t
		delete(h.tickets, t.key)
	})
	if err != nil || ticket == nil {
		fail(w, 409, "invalid_ticket")
		return
	}
	defer func() { h.S.Write(service.Durable, func(tx *store.Tx) { h.drop(ticket) }) }()
	u := websocket.Upgrader{Subprotocols: []string{"royal100"}, CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == h.Origin }}
	conn, err := u.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(4096)
	conn.SetReadDeadline(ticket.until)
	kind, data, err := conn.ReadMessage()
	var first struct {
		Type string `json:"type"`
		View *view  `json:"view"`
	}
	if err != nil || kind != websocket.TextMessage || !decode(bytes.NewReader(data), &first) || first.Type != "view" || first.View == nil || *first.View != ticket.target {
		return
	}
	c := &client{user: ticket.user, view: ticket.target, id: service.Token(16), slot: ticket.slot, conn: conn, out: make(chan packet, 64), done: make(chan string, 1)}
	code := "stale_handle"
	err = h.S.Write(service.Shared, func(tx *store.Tx) {
		s := ticket.slot
		if s.pending != ticket || s.current != ticket.incumbent || !ticket.user.Valid(tx) || !time.Now().Before(ticket.until) || s.reserved && !h.S.Seated(s.account) {
			return
		}
		var remove []string
		if s.current != nil {
			remove = []string{s.current.id}
		}
		if !h.S.Switch(tx, remove, c.id, service.Membership{Account: c.user.Account, Game: c.view.Game}) {
			code = "refresh_game"
			return
		}
		tx.After(func() {
			if s.current != nil {
				s.current.stop("replaced")
			}
			s.current = c
			s.net = ticket.net
			s.handle = ticket.handle
			s.pending = nil
			c.snapshot(h)
			code = ""
		})
	})
	if err != nil || code != "" {
		if err != nil {
			code = err.Error()
		}
		conn.WriteJSON(object{"type": "error", "code": code})
		return
	}
	h.serve(c)
}
