package transport

import (
	"bytes"
	"github.com/gorilla/websocket"
	"regexp"
	"royal100/internal/match"
	"royal100/internal/service"
	"royal100/internal/store"
	"sort"
	"sync/atomic"
	"time"
)

type packet struct {
	body       []byte
	generation int64
	private    bool
}
type client struct {
	chat    delivery
	user    service.Session
	view    view
	id      string
	slot    *slot
	conn    *websocket.Conn
	out     chan packet
	done    chan string
	bytes   atomic.Int64
	stopped atomic.Bool
}

func (c *client) stop(reason string) {
	if c.stopped.CompareAndSwap(false, true) {
		c.done <- reason
	}
}
func (c *client) send(v any) { c.queue(packet{body: store.JSON(v)}) }
func (c *client) queue(p packet) {
	if c.stopped.Load() {
		return
	}
	if c.bytes.Add(int64(len(p.body))) > 1<<20 {
		c.stop("overflow")
		return
	}
	select {
	case c.out <- p:
	default:
		c.stop("overflow")
	}
}
func (h *Server) each(f func(*client)) {
	for _, s := range h.slots {
		if s.current != nil && !s.current.stopped.Load() {
			f(s.current)
		}
	}
}
func (h *Server) notify(a string, o service.Outcome) {
	h.each(func(c *client) {
		if c.user.Account == a {
			c.send(object{"type": "outcome", "outcome": o})
		}
	})
}
func (h *Server) revoke(tx *store.Tx, generation string) {
	var remove []string
	for _, s := range h.slots {
		if t := s.pending; t != nil && t.user.Generation == generation {
			tx.After(func() { h.drop(t) })
		}
		if c := s.current; c != nil && c.user.Generation == generation {
			remove = append(remove, c.id)
			tx.After(func() { c.stop("revoked"); h.release(c) })
		}
	}
	if len(remove) > 0 {
		h.S.Switch(tx, remove, "", service.Membership{})
	}
}
func (h *Server) release(c *client) {
	s := c.slot
	if s.current != c {
		return
	}
	h.drop(s.pending)
	delete(h.slots, s.id)
	s.current = nil
}
func (h *Server) rebalance(a string, preferred *client) {
	if a == "" {
		return
	}
	_, _, _, reserved := h.counts(a, "")
	if h.S.Seated(a) {
		if reserved == nil {
			if preferred != nil && preferred.slot.current == preferred {
				preferred.slot.reserved = true
				return
			}
			for _, s := range h.slots {
				if s.account == a && s.current != nil {
					s.reserved = true
					return
				}
			}
		}
	} else if reserved != nil {
		h.drop(reserved.pending)
		if c := reserved.current; c != nil {
			host, local, _, _ := h.counts(a, reserved.net)
			if host >= 96 || local >= 32 {
				c.queue(packet{})
				return
			}
			reserved.reserved = false
		}
	}
}
func (h *Server) lobby(a string) object {
	games := make([]object, 0, len(h.S.Games))
	mine := []object{}
	now := h.S.Now()
	for _, g := range h.S.Games {
		o := summary(g, h.S.Aliases, now)
		o["present"] = h.S.Present(g.ID, g.Creator)
		games = append(games, o)
		if g.Seated(a) {
			mine = append(mine, o)
		}
	}
	sort.Slice(games, func(i, j int) bool { return games[i]["id"].(string) < games[j]["id"].(string) })
	return object{"games": games, "mine": mine, "create": h.S.Availability(a, true), "join": h.S.Availability(a, false)}
}
func (c *client) snapshot(h *Server) {
	msg := object{"type": "snapshot", "view": c.view, "socket": c.id, "window": h.S.Window, "session": c.user.Generation, "lobby": h.lobby(c.user.Account)}
	if g, ok := h.S.Games[c.view.Game]; ok {
		msg["game"] = board(g, h.S.Aliases, h.S.Now(), c.user.Account)
	}
	c.send(msg)
}
func (h *Server) publish(prev, g match.State) {
	lobbies := map[string][]byte{}
	h.each(func(c *client) {
		a := c.user.Account
		if c.view.Game == g.ID {
			if g.Status != "playing" {
				c.chat = delivery{}
			}
			c.send(object{"type": "game", "view": c.view, "game": board(g, h.S.Aliases, h.S.Now(), a)})
		}
		if lobbies[a] == nil {
			lobbies[a] = store.JSON(object{"type": "lobby", "lobby": h.lobby(a)})
		}
		c.queue(packet{body: lobbies[a]})
	})
	if !g.Live() && !g.Pending() {
		h.rebalance(g.Creator, nil)
		h.rebalance(g.Guest, nil)
	}
}
func (h *Server) serve(c *client) {
	conn := c.conn
	defer func() {
		c.stop("closed")
		h.S.Write(service.Durable, func(tx *store.Tx) {
			if c.slot.current == c {
				tx.After(func() { h.release(c) })
				h.S.Switch(tx, []string{c.id}, "", service.Membership{})
			}
		})
	}()
	go h.write(c)
	conn.SetReadDeadline(time.Now().Add(60 * time.Second))
	conn.SetPongHandler(func(string) error {
		conn.SetReadDeadline(time.Now().Add(60 * time.Second))
		return h.S.Write(service.Durable, func(tx *store.Tx) {
			if c.slot.current != c || !c.user.Valid(tx) {
				c.stop("revoked")
				return
			}
			if g := h.S.Games[c.view.Game]; g.Status == "open" && g.Creator == c.user.Account {
				h.S.Switch(tx, []string{c.id}, c.id, service.Membership{Account: c.user.Account, Game: c.view.Game})
			}
		})
	})
	for !c.stopped.Load() {
		kind, b, err := conn.ReadMessage()
		if err != nil || kind != websocket.TextMessage {
			return
		}
		h.message(c, b)
	}
}
func (h *Server) write(c *client) {
	defer c.conn.Close()
	tick := time.NewTicker(20 * time.Second)
	defer tick.Stop()
	for {
		select {
		case reason := <-c.done:
			c.conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4000, reason), time.Now().Add(time.Second))
			return
		case <-tick.C:
			if c.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second)) != nil {
				return
			}
		case p := <-c.out:
			if c.stopped.Load() {
				continue
			}
			if p.body == nil {
				return
			}
			c.bytes.Add(-int64(len(p.body)))
			if p.private {
				allowed := false
				if h.S.Write(service.Durable, func(tx *store.Tx) {
					allowed = c.view.Generation == p.generation && h.chatAllowed(tx, c)
				}) != nil || !allowed {
					continue
				}
			}
			c.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if c.conn.WriteMessage(websocket.TextMessage, p.body) != nil {
				return
			}
		}
	}
}

var square = regexp.MustCompile(`^[a-j](10|[1-9])$`)
var promotion = regexp.MustCompile(`^[qrbn]?$`)

func valid(c match.Command) bool {
	if !opaque.MatchString(c.ID.Nonce) || !opaque.MatchString(c.ID.Window) || c.BoardRevision < 0 || c.BoardRevision > safe {
		return false
	}
	if c.Kind == "create" {
		return c.GameID == "" && c.Settings != nil && len(c.Settings.Opponent) <= 32
	}
	if !opaque.MatchString(c.GameID) || c.Settings != nil {
		return false
	}
	switch c.Kind {
	case "join", "cancel", "resign":
		return true
	case "move":
		return c.BoardRevision > 0 && square.MatchString(c.From) && square.MatchString(c.To) && promotion.MatchString(c.Promotion)
	case "coronation":
		return c.BoardRevision > 0 && (c.Choice == "accept" || c.Choice == "decline")
	case "acceptDraw", "declineDraw":
		return len(c.OfferID) == 45
	}
	return false
}

type message struct {
	Type string `json:"type"`
	View *view  `json:"view,omitempty"`
	match.Command
	Text   string `json:"text,omitempty"`
	After  int64  `json:"after,omitempty"`
	Before int64  `json:"before,omitempty"`
}

func (h *Server) message(c *client, data []byte) {
	var m message
	if !decode(bytes.NewReader(data), &m) || !(m.Type == "view" && m.View != nil || m.Type == "command" && valid(m.Command) || m.View != nil && (m.Type == "chatPage" || m.Type == "chatAck" || m.Type == "chatSend")) {
		c.send(object{"type": "error", "code": "invalid_request"})
		return
	}
	class := service.Shared
	if m.Type == "command" && m.Kind != "create" && m.Kind != "join" && m.Kind != "cancel" {
		class = service.Play
	}
	var outcome service.Outcome
	err := h.S.Write(class, func(tx *store.Tx) {
		if c.slot.current != c || c.stopped.Load() {
			return
		}
		if !c.user.Valid(tx) {
			c.stop("revoked")
			return
		}
		if m.Type == "view" {
			if m.View.Generation <= c.view.Generation {
				return
			}
			if !h.S.Switch(tx, []string{c.id}, c.id, service.Membership{Account: c.user.Account, Game: m.View.Game}) {
				c.send(object{"type": "error", "code": "refresh_game", "view": m.View})
				return
			}
			tx.After(func() { c.chat = delivery{}; c.view = *m.View; c.snapshot(h) })
			return
		}
		if m.Type != "command" {
			h.chat(tx, c, m)
			return
		}
		if c.user.Account == "" {
			outcome = service.Outcome{ID: m.ID, Code: "sign_in"}
			c.send(object{"type": "outcome", "outcome": outcome})
			return
		}
		if class == service.Play {
			outcome = h.S.Receive(tx, c.user.Account, c.user.Generation, m.Command)
		} else {
			outcome = h.S.Lobby(tx, c.user, m.Command)
			tx.After(func() { h.rebalance(c.user.Account, c) })
		}
		tx.After(func() {
			kind := "outcome"
			if outcome.Code == "received" {
				kind = "received"
			}
			c.send(object{"type": kind, "outcome": outcome})
		})
	})
	if err != nil {
		if m.Type == "view" {
			c.stop("busy")
		} else if m.Type == "command" {
			c.send(object{"type": "outcome", "outcome": service.BusyOutcome(m.Command)})
		} else {
			c.send(object{"type": "chatError", "view": m.View, "code": "busy", "operation": m.Type})
		}
	}
}
