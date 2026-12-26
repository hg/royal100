package transport

import (
	"net/http"
	"royal100/internal/store"
	"strings"
	"unicode/utf8"
)

func (h *Server) leaderboard(w http.ResponseWriter, r *http.Request) {
	rows, err := h.S.DB.Reader.Query(`SELECT alias,count(*) AS wins FROM results JOIN accounts ON winner=id
 WHERE winner IS NOT NULL GROUP BY winner ORDER BY wins DESC, alias COLLATE BINARY, winner LIMIT 10`)
	if err != nil {
		fail(w, 503, "storage")
		return
	}
	defer rows.Close()
	leaders := []object{}
	for rows.Next() {
		var name string
		var wins int
		if rows.Scan(&name, &wins) != nil {
			fail(w, 503, "storage")
			return
		}
		leaders = append(leaders, object{"rank": len(leaders) + 1, "alias": name, "wins": wins})
	}
	if rows.Err() != nil {
		fail(w, 503, "storage")
		return
	}
	reply(w, 200, leaders)
}

type delivery struct {
	high, waiting int64
	live          bool
}
type line struct {
	Seq    int64  `json:"seq"`
	Sender string `json:"sender"`
	Text   string `json:"text"`
	Sent   int64  `json:"sent"`
}

func (h *Server) chatAllowed(t *store.Tx, c *client) bool {
	g := h.S.Games[c.view.Game]
	return c.slot.current == c && !c.stopped.Load() && g.Status == "playing" && g.Seated(c.user.Account) && c.user.Valid(t)
}
func (c *client) private(data object) {
	data["view"] = c.view
	c.queue(packet{body: store.JSON(data), private: true, generation: c.view.Generation})
}
func (h *Server) chat(t *store.Tx, c *client, m message) {
	if *m.View != c.view || !h.chatAllowed(t, c) || m.After < 0 || m.Before < 0 || m.Before > safe || m.After > safe {
		return
	}
	id := c.view.Game
	high := int64(t.Count("SELECT chat_high FROM games WHERE id=?", id))
	if m.Type == "chatSend" {
		if strings.TrimSpace(m.Text) == "" || utf8.RuneCountInString(m.Text) > 500 {
			c.send(object{"type": "chatError", "view": m.View, "code": "invalid_message", "operation": m.Type})
			return
		}
		if !h.allow("chat:"+c.user.Account, 30) {
			c.send(object{"type": "chatError", "view": m.View, "code": "rate_limit", "operation": m.Type})
			return
		}
		msg := line{high + 1, c.user.Alias, m.Text, t.Now / 1000}
		t.Exec("UPDATE games SET chat_high=? WHERE id=?", msg.Seq, id)
		t.Exec("INSERT INTO chat VALUES(?,?,?,?,?)", id, msg.Seq, c.user.Account, msg.Text, t.Now)
		t.After(func() {
			h.each(func(other *client) {
				if other.view.Game == id && other.chat.live && h.S.Games[id].Seated(other.user.Account) {
					other.private(object{"type": "chatMessage", "messages": []line{msg}})
				}
			})
		})
		return
	}
	// The ACK and high-water comparison share the message writer. While the
	// client is catching up, new messages consume only SQLite storage.
	older := m.Before != 0
	after, through := m.After, high
	if older {
		if m.Type != "chatPage" || m.After != 0 {
			return
		}
		through = min(high, m.Before-1)
		after = max(0, through-50)
	} else if m.Type == "chatAck" {
		if c.chat.waiting == 0 || after != c.chat.waiting {
			return
		}
		if after < c.chat.high {
			through = c.chat.high
		}
	} else if after == 0 {
		after = max(0, high-50)
	}
	if after > through {
		return
	}
	if after == high && !older {
		t.After(func() { c.chat = delivery{live: true} })
		return
	}
	rows, err := t.Query(`SELECT seq,alias,text,sent/1000 FROM chat JOIN accounts ON sender=accounts.id
 WHERE game=? AND seq>? AND seq<=? ORDER BY seq LIMIT 50`, id, after, through)
	store.Must(err)
	defer rows.Close()
	page := []line{}
	for rows.Next() {
		var item line
		store.Must(rows.Scan(&item.Seq, &item.Sender, &item.Text, &item.Sent))
		page = append(page, item)
	}
	store.Must(rows.Err())
	if len(page) == 0 {
		return
	}
	t.After(func() {
		if !older {
			c.chat = delivery{high: through, waiting: page[len(page)-1].Seq}
		}
		c.private(object{"type": "chatPage", "messages": page, "older": older})
	})
}
