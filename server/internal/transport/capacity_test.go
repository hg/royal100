package transport

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"royal100/internal/match"
	"royal100/internal/rules"
	"royal100/internal/service"
	"royal100/internal/store"
)

type inspector struct{}

func (inspector) Call(_ context.Context, r rules.Request) (rules.Reply, error) {
	return rules.Reply{State: rules.State{Position: r.Position, Turn: "white", Legal: []string{"a2a3"}}}, nil
}

// Exercise the maximum set of independent seats over real socket upgrades.
// Use a fixed board so only recovery, capacity and fan-out are under test.
func TestFullHost(t *testing.T) {
	if testing.Short() {
		t.Skip("608 connections")
	}
	db, err := store.Open(t.TempDir() + "/capacity.db")
	if err != nil {
		t.Fatal(err)
	}
	txn, err := db.Writer.Begin()
	if err != nil {
		t.Fatal(err)
	}
	tx := &store.Tx{Tx: txn, Now: time.Now().UnixMicro()}
	type player struct{ account, cookie, game string }
	var players []player
	for range 256 {
		g := match.State{ID: service.Token(16), Creator: service.Token(16), Guest: service.Token(16), Settings: match.Settings{Preset: "correspondence"}}
		g = match.Start(g, rules.State{Position: rules.Position{Fen: rules.Start}, Turn: "white"}, g.Creator, tx.Now)
		tx.Exec("INSERT INTO games(id,status,deadline,body) VALUES(?,?,?,?)", g.ID, g.Status, g.Deadline, store.JSON(g))
		for i, a := range []string{g.Creator, g.Guest} {
			token := service.Token(32)
			tx.Exec("INSERT INTO accounts VALUES(?,?,NULL,0,'')", a, a[:10])
			tx.Exec("INSERT INTO sessions VALUES(?,?,?,?,0)", service.Digest(token), a, service.Token(16), tx.Now+3600e6)
			tx.Exec("INSERT INTO seats VALUES(?,?,?,?)", g.ID, i+1, a, []string{"white", "black"}[i])
			players = append(players, player{a, token, g.ID})
		}
	}
	store.Must(tx.Commit())
	s, err := service.New(db, inspector{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	const origin = "https://example.test"
	h := New(s, origin)
	store.Must(s.Start())
	server := httptest.NewServer(h.Handler())
	defer server.Close()
	var sockets []*websocket.Conn
	defer func() {
		for _, c := range sockets {
			c.Close()
		}
	}()
	var window string
	connect := func(p player, net string, expected int) {
		t.Helper()
		v := view{Generation: 1, Game: p.game}
		body := store.JSON(object{"view": v})
		req, err := http.NewRequest("POST", server.URL+"/api/ws-admissions", bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Origin", origin)
		req.Header.Set("X-Royal100-Version", Version)
		req.Header.Set("X-Forwarded-For", net)
		if p.cookie != "" {
			req.AddCookie(&http.Cookie{Name: prefix + "test", Value: p.cookie})
		}
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil || res.StatusCode != expected {
			t.Fatalf("slot %d: %v %d %s", len(sockets), err, res.StatusCode, data)
		}
		if expected != 200 {
			return
		}
		var a struct{ Ticket string }
		store.Decode(data, &a)
		d := websocket.Dialer{Subprotocols: []string{"royal100", "ticket." + a.Ticket}}
		c, _, err := d.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/ws", req.Header)
		if err != nil {
			t.Fatal(err)
		}
		sockets = append(sockets, c)
		store.Must(c.WriteJSON(object{"type": "view", "view": v}))
		c.SetReadDeadline(time.Now().Add(30 * time.Second))
		_, snap, err := c.ReadMessage()
		if err != nil || !bytes.Contains(snap, []byte(`"type":"snapshot"`)) {
			t.Fatal(err, "missing snapshot")
		}
		if p.cookie != "" && !bytes.Contains(snap, []byte(`"mine":[{`)) {
			t.Fatal("missing seat")
		}
		if window == "" {
			var msg struct{ Window string }
			store.Decode(snap, &msg)
			window = msg.Window
		}
	}
	for i := range 96 {
		connect(player{}, fmt.Sprintf("192.0.2.%d", i/32+1), 200)
	}
	connect(player{}, "192.0.2.4", 503)
	for _, p := range players {
		connect(p, "192.0.2.1", 200)
	}
	p := players[len(players)-1]
	connect(p, "192.0.2.1", 503)
	last := sockets[len(sockets)-1]
	store.Must(last.WriteJSON(object{"type": "command", "kind": "resign", "gameId": p.game, "id": match.ID{Window: window, Nonce: service.Token(16)}}))
	for _, c := range []*websocket.Conn{last, sockets[0]} {
		var gotFinal bool
		for {
			var msg struct {
				Type  string
				Game  struct{ Status string }
				Lobby struct{ Games, Mine []struct{ ID string } }
			}
			if err := c.ReadJSON(&msg); err != nil {
				t.Fatal(err)
			}
			if msg.Type == "game" && msg.Game.Status == "finished" {
				gotFinal = true
			}
			if msg.Type == "lobby" {
				if len(msg.Lobby.Games) != 255 || len(msg.Lobby.Mine) != 0 || gotFinal != (c == last) {
					t.Fatal("stale lobby or private data")
				}
				break
			}
		}
	}
}
