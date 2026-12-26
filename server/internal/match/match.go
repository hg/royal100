// Package match is a pure receipt-ordered controller. Times are UTC
// microseconds; dispatch and persistence never run inside these transitions.
package match

import (
	"royal100/internal/rules"
	"slices"
)

const Second int64 = 1_000_000

type Control struct{ Initial, Increment int64 }

var Presets = map[string]Control{
	"5+0": {300 * Second, 0}, "10+10": {600 * Second, 10 * Second}, "30+20": {1800 * Second, 20 * Second},
	"correspondence": {30 * 86400 * Second, 86400 * Second},
}

type Settings struct {
	Preset   string `json:"preset"`
	Variant  string `json:"variant"`
	Color    string `json:"color"`
	Opponent string `json:"opponent,omitempty"`
}
type ID struct {
	Window string `json:"window"`
	Nonce  string `json:"nonce"`
}
type Command struct {
	ID            ID        `json:"id"`
	Kind          string    `json:"kind"`
	GameID        string    `json:"gameId,omitempty"`
	Settings      *Settings `json:"settings,omitempty"`
	BoardRevision int64     `json:"boardRevision,omitempty"`
	From          string    `json:"from,omitempty"`
	To            string    `json:"to,omitempty"`
	Promotion     string    `json:"promotion,omitempty"`
	OfferDraw     bool      `json:"offerDraw,omitempty"`
	OfferID       string    `json:"offerId,omitempty"`
	Choice        string    `json:"choice,omitempty"`
}
type Receipt struct {
	Command
	Account, Session               string
	Sequence, ReceivedAt, Observed int64
	Attempts                       int
}
type Offer struct {
	ID   string `json:"id"`
	Side string `json:"side"`
}
type State struct {
	ID, Status, Creator, Guest, Whitelist                 string
	Settings                                              Settings
	White, Black                                          string
	Revision, BoardRevision, Through, StartThrough, Frame int64
	Remaining                                             [2]int64
	StartedAt, Deadline, ReviewUntil                      int64
	Failures                                              int
	Board                                                 rules.State
	Offer                                                 *Offer
	Result                                                *rules.Result
}

func (g State) Player(side string) string {
	if side == "white" {
		return g.White
	}
	if side == "black" {
		return g.Black
	}
	return ""
}
func (g State) Seated(a string) bool { return a != "" && (a == g.Creator || a == g.Guest) }
func (g State) Live() bool           { return g.Status == "playing" || g.Status == "review" }
func (g State) Pending() bool        { return g.Status == "open" || g.Status == "waiting" }
func (g State) Active() int {
	if g.Board.Turn == "black" {
		return 1
	}
	return 0
}
func Other(side string) string {
	if side == "white" {
		return "black"
	}
	return "white"
}
func Start(g State, board rules.State, white string, now int64) State {
	g.White, g.Black = white, g.Guest
	if g.White == g.Guest {
		g.Black = g.Creator
	}
	g.Status = "playing"
	g.Board = board
	g.Revision++
	g.BoardRevision = 1
	initial := Presets[g.Settings.Preset].Initial
	g.Remaining = [2]int64{initial, initial}
	g.StartedAt = now
	g.Deadline = now + initial
	return g
}

type Transition struct {
	Next    State
	Code    string
	Request *rules.Request
}

func End(g State, result rules.Result) State {
	g.Revision++
	g.Frame++
	g.Result = &result
	g.Offer = nil
	g.Deadline = 0
	g.ReviewUntil = 0
	g.Status = "finished"
	if result.State == "Void" {
		g.Status = "void"
	}
	return g
}
func Timeout(g State) State {
	g.Remaining[g.Active()] = 0
	return End(g, rules.Result{State: "Win", Side: Other(g.Board.Turn), Reason: "Timeout"})
}
func effective(g State, r Receipt) int64 {
	if r.Sequence <= g.StartThrough {
		return g.StartedAt
	}
	return max(g.StartedAt, r.ReceivedAt)
}
func Prepare(g State, r Receipt) Transition {
	reject := func(code string) Transition { return Transition{Next: g, Code: code} }
	if !g.Live() {
		return reject("game_over")
	}
	if !g.Seated(r.Account) {
		return reject("not_seated")
	}
	board := r.Kind == "move" || r.Kind == "coronation"
	if board && r.Sequence <= g.StartThrough {
		return reject("early")
	}
	at := effective(g, r)
	if at >= g.Deadline {
		return Transition{Next: Timeout(g), Code: "timeout"}
	}
	if board {
		if r.BoardRevision != g.BoardRevision || r.Observed != g.BoardRevision {
			return reject("stale_board")
		}
		if g.Player(g.Board.Turn) != r.Account {
			return reject("wrong_turn")
		}
		action := r.From + r.To + r.Promotion
		if r.Kind == "coronation" {
			action = r.Choice
		}
		if (g.Board.Pending != nil) != (r.Kind == "coronation") || !slices.Contains(g.Board.Legal, action) {
			return reject("illegal_action")
		}
		return Transition{Next: g, Request: &rules.Request{Position: g.Board.Position, Action: action}}
	}
	switch r.Kind {
	case "resign":
		side := "white"
		if r.Account == g.White {
			side = "black"
		}
		g.Remaining[g.Active()] = g.Deadline - at
		g = End(g, rules.Result{State: "Win", Side: side, Reason: "Resign"})
	case "acceptDraw", "declineDraw":
		if g.Offer == nil || g.Offer.ID != r.OfferID || g.Player(g.Offer.Side) == r.Account {
			return reject("invalid_offer")
		}
		if r.Kind == "acceptDraw" {
			g.Remaining[g.Active()] = g.Deadline - at
			g = End(g, rules.Result{State: "Draw", Reason: "Agreement"})
		} else {
			g.Offer = nil
			g.Revision++
		}
	default:
		return reject("invalid_action")
	}
	return Transition{Next: g}
}
func Resolve(g State, r Receipt, reply rules.Reply, now, through int64) Transition {
	t := Prepare(g, r)
	if t.Request == nil {
		return t
	}
	if reply.Code != "" {
		return Transition{Next: g, Code: reply.Code}
	}
	i := g.Active()
	g.Remaining[i] = g.Deadline - effective(g, r)
	if r.Kind == "move" {
		g.Remaining[i] += Presets[g.Settings.Preset].Increment
		g.Offer = nil
		if r.OfferDraw {
			g.Offer = &Offer{r.ID.Window + "." + r.ID.Nonce, g.Board.Turn}
		}
	}
	g.Board = reply.State
	g.BoardRevision++
	if g.Board.Result != nil {
		return Transition{Next: End(g, *g.Board.Result)}
	}
	g.Revision++
	g.Frame++
	g.StartedAt = now
	g.StartThrough = through
	g.Deadline = now + g.Remaining[g.Active()]
	return Transition{Next: g}
}
