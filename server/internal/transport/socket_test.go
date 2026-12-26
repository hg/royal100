package transport

import (
	"bytes"
	"encoding/json"
	"os"
	"royal100/internal/match"
	"royal100/internal/service"
	"testing"
)

func TestExamples(t *testing.T) {
	for _, name := range []string{"view", "command", "error", "outcome"} {
		b, err := os.ReadFile("../../testdata/protocol/" + name + ".json")
		if err != nil {
			t.Fatal(err)
		}
		if name == "command" || name == "view" {
			var m message
			if !decode(bytes.NewReader(b), &m) || name == "command" && !valid(m.Command) {
				t.Fatal(name)
			}
		} else {
			var v struct {
				Code, Type string
				Outcome    service.Outcome
			}
			if json.Unmarshal(b, &v) != nil || v.Code == "" && v.Outcome.Code == "" {
				t.Fatal(name)
			}
		}
	}
}
func TestReserved(t *testing.T) {
	s := &service.Service{Games: map[string]match.State{"g": {Creator: "one", Guest: "two"}}}
	h := New(s, "")
	input := admission{View: &view{}}
	for range 32 {
		if status, _ := h.reserve(service.Session{}, "test", input); status != 200 {
			t.Fatal(status)
		}
	}
	if status, _ := h.reserve(service.Session{}, "test", input); status != 429 {
		t.Fatal(status)
	}
	if status, _ := h.reserve(service.Session{Account: "one"}, "test", input); status != 200 {
		t.Fatal(status)
	}
	if status, _ := h.reserve(service.Session{Account: "one"}, "test", input); status != 429 {
		t.Fatal(status)
	}
}
