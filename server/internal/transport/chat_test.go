package transport

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"royal100/internal/match"
	"royal100/internal/service"
	"royal100/internal/store"
)

func TestChatCatchUp(t *testing.T) {
	path := t.TempDir() + "/chat.db"
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	g := match.State{ID: service.Token(16), Creator: "A", Guest: "B", Status: "playing"}
	_, err = db.Writer.Exec(`INSERT INTO accounts VALUES('A','Anna',NULL,0,''),('B','Ben',NULL,0,''),('C','Carl',NULL,0,'');
	INSERT INTO sessions SELECT id,id,id,1000,0 FROM accounts;
	INSERT INTO games VALUES(?,'playing',1000,?,153);
	WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<153)
	INSERT INTO chat SELECT ?,i,'A','private',0 FROM n`, g.ID, store.JSON(g), g.ID)
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	db, err = store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	h := New(&service.Service{DB: db, Games: map[string]match.State{g.ID: g}}, "")
	v := view{Generation: 1, Game: g.ID}
	join := func(id string) *client {
		s := &slot{id: id, account: id}
		c := &client{user: service.Session{Account: id, Digest: id, Generation: id, Alias: id}, view: v, slot: s, out: make(chan packet, 2), done: make(chan string, 1)}
		s.current = c
		h.slots[id] = s
		return c
	}
	a, b, spectator := join("A"), join("B"), join("C")
	send := func(c *client, m message) {
		tx, err := db.Writer.Begin()
		if err != nil {
			t.Fatal(err)
		}
		job := &store.Tx{Tx: tx, Now: 100}
		m.View = &v
		h.chat(job, c, m)
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		job.Publish()
	}
	expect := func(c *client, first, last int64) {
		t.Helper()
		if len(c.out) != 1 {
			t.Fatalf("expected one packet for %d..%d", first, last)
		}
		p := <-c.out
		var msg struct{ Messages []line }
		store.Decode(p.body, &msg)
		if !p.private || p.generation != v.Generation || int64(len(msg.Messages)) != last-first+1 {
			t.Fatal(msg)
		}
		for i, m := range msg.Messages {
			if m.Seq != first+int64(i) {
				t.Fatal(m.Seq)
			}
		}
	}
	send(spectator, message{Type: "chatPage"})
	send(spectator, message{Type: "chatSend", Text: "forbidden"})
	send(a, message{Type: "chatPage"})
	expect(a, 104, 153)
	send(a, message{Type: "chatPage", Before: 104})
	expect(a, 54, 103)
	send(b, message{Type: "chatPage", After: 1})
	expect(b, 2, 51)
	send(a, message{Type: "chatSend", Text: strings.Repeat("👑", 500)})
	send(b, message{Type: "chatAck", After: 52})
	if len(b.out) != 0 {
		t.Fatal("ack skipped a page")
	}
	for _, bounds := range [][2]int64{{52, 101}, {102, 151}, {152, 153}, {154, 154}} {
		send(b, message{Type: "chatAck", After: bounds[0] - 1})
		expect(b, bounds[0], bounds[1])
	}
	send(b, message{Type: "chatAck", After: 154})
	send(a, message{Type: "chatSend", Text: "live"})
	expect(b, 155, 155)
	send(a, message{Type: "chatSend", Text: strings.Repeat("👑", 501)})
	if len(a.out) != 1 || !strings.Contains(string((<-a.out).body), "invalid_message") {
		t.Fatal("length")
	}
	for range 28 {
		send(a, message{Type: "chatSend", Text: "live"})
		<-b.out
	}
	send(a, message{Type: "chatSend", Text: "blocked"})
	if len(a.out) != 1 || !strings.Contains(string((<-a.out).body), "rate_limit") {
		t.Fatal("rate")
	}
	if _, err = db.Writer.Exec("UPDATE sessions SET revoked=1 WHERE digest='B'"); err != nil {
		t.Fatal(err)
	}
	send(b, message{Type: "chatPage"})
	if len(spectator.out)+len(b.out) != 0 {
		t.Fatal("unauthorized delivery")
	}
}

func TestLeaderboard(t *testing.T) {
	db, err := store.Open(t.TempDir() + "/leaders.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := 11; i >= 0; i-- {
		name := fmt.Sprintf("Player%02d", i)
		_, err = db.Writer.Exec(`INSERT INTO accounts VALUES(?,?,NULL,0,'');
		INSERT INTO games(id,status,deadline,body) VALUES(?,'finished',0,'{}');
		INSERT INTO results VALUES(?,0,'Timeout',?)`, i, name, i, i, i)
		if err != nil {
			t.Fatal(err)
		}
	}
	_, err = db.Writer.Exec(`INSERT INTO games(id,status,deadline,body) VALUES('r','finished',0,'{}'),('d','finished',0,'{}'),('v','void',0,'{}');
	INSERT INTO results VALUES('r',1,'Resign','11'),('d',2,'Agreement',NULL)`)
	if err != nil {
		t.Fatal(err)
	}
	h := New(&service.Service{DB: db}, "")
	r := httptest.NewRequest("GET", "/api/leaderboard", nil)
	r.Header.Set("X-Royal100-Version", Version)
	w := httptest.NewRecorder()
	h.Handler().ServeHTTP(w, r)
	var rows []struct {
		Rank, Wins int
		Alias      string
	}
	if json.Unmarshal(w.Body.Bytes(), &rows) != nil || len(rows) != 10 || rows[0].Alias != "Player11" || rows[0].Wins != 2 || rows[1].Alias != "Player00" || rows[9].Alias != "Player08" || rows[9].Rank != 10 {
		t.Fatal(w.Body.String())
	}
}
