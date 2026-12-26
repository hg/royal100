package transport

import (
	"encoding/json"
	"io"
	"net/http"
	"net/netip"
	"royal100/internal/service"
	"royal100/internal/store"
	"strings"
	"time"
)

const Version = "1"
const prefix = "__Host-royal100-"

type object = map[string]any
type Server struct {
	S        *service.Service
	Origin   string
	slots    map[string]*slot
	tickets  map[string]*ticket
	attempts map[string][]int64
}

func New(s *service.Service, origin string) *Server {
	h := &Server{S: s, Origin: origin, slots: map[string]*slot{}, tickets: map[string]*ticket{}, attempts: map[string][]int64{}}
	s.Publish = h.publish
	s.PublishPresence = h.publishPresence
	s.Revoke = h.revoke
	s.Notify = h.notify
	s.Rotate = func() { h.each(func(c *client) { c.send(object{"type": "window", "window": s.Window}) }) }
	return h
}

// The two existing HTTPS sites have independent host-only cookies and saves.
func (h *Server) sameOrigin(r *http.Request) bool {
	expected := h.Origin
	if expected == "https://royalchess100.com" && r.Host == "www.royalchess100.com" {
		expected = "https://www.royalchess100.com"
	}
	return r.Header.Get("Origin") == expected && expected != ""
}
func (h *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/session", h.session)
	mux.HandleFunc("POST /api/session/{op}", h.session)
	mux.HandleFunc("POST /api/ws-admissions", h.admit)
	mux.HandleFunc("GET /ws", h.upgrade)
	mux.HandleFunc("GET /api/games/{id}", h.game)
	mux.HandleFunc("GET /api/games/{id}/frames", h.game)
	mux.HandleFunc("GET /api/archive", h.archive)
	mux.HandleFunc("GET /api/leaderboard", h.leaderboard)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.URL.Path != "/ws" && r.Header.Get("X-Royal100-Version") != Version {
			fail(w, 409, "reload_required")
			return
		}
		if (r.Method != "GET" || r.URL.Path == "/ws") && !h.sameOrigin(r) {
			fail(w, 403, "origin")
			return
		}
		if h.S.Failed.Load() {
			fail(w, 503, "unavailable")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 4096)
		mux.ServeHTTP(w, r)
	})
}
func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, status int, code string) {
	if status == 429 || status == 503 {
		w.Header().Set("Retry-After", "2")
	}
	reply(w, status, object{"code": code})
}
func decode(r io.Reader, v any) bool {
	d := json.NewDecoder(r)
	d.DisallowUnknownFields()
	return d.Decode(v) == nil && d.Decode(new(any)) == io.EOF
}
func network(r *http.Request) string {
	addr, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return "unknown"
	}
	ip := addr.Addr().Unmap()
	if ip.IsLoopback() {
		if client, err := netip.ParseAddr(strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-For"), ",")[0])); err == nil {
			ip = client.Unmap()
		}
	}
	if ip.Is6() {
		return netip.PrefixFrom(ip, 64).Masked().String()
	}
	return ip.String()
}
func cookies(r *http.Request) ([]string, map[string]string) {
	var ds []string
	names := map[string]string{}
	for _, c := range r.Cookies() {
		if strings.HasPrefix(c.Name, prefix) && len(c.Value) == 43 {
			d := service.Digest(c.Value)
			ds = append(ds, d)
			names[c.Name] = d
		}
	}
	return ds, names
}
func cookie(w http.ResponseWriter, name, value string) {
	age := 400 * 86400
	if value == "" {
		age = -1
	}
	http.SetCookie(w, &http.Cookie{Name: name, Value: value, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: age})
}
func (h *Server) current(r *http.Request) (service.Session, error) {
	ds, _ := cookies(r)
	return service.Lookup(h.S.DB.Reader, h.S.Now(), ds)
}
func (h *Server) allow(key string, limit int) bool {
	now := time.Now().UnixMicro()
	list := h.attempts[key]
	for len(list) > 0 && list[0] <= now-60e6 {
		list = list[1:]
	}
	if len(list) >= limit {
		return false
	}
	if len(h.attempts) > 1024 {
		for k, v := range h.attempts {
			if v[len(v)-1] <= now-60e6 {
				delete(h.attempts, k)
			}
		}
	}
	h.attempts[key] = append(list, now)
	return true
}
func (h *Server) session(w http.ResponseWriter, r *http.Request) {
	a, err := h.current(r)
	if err != nil {
		fail(w, 503, "unavailable")
		return
	}
	if r.Method == "GET" {
		reply(w, 200, a)
		return
	}
	var body service.Auth
	if !decode(r.Body, &body) {
		fail(w, 400, "invalid_request")
		return
	}
	ds, names := cookies(r)
	op := r.PathValue("op")
	id, token := service.Token(16), service.Token(32)
	code := ""
	err = h.S.Write(service.Shared, func(t *store.Tx) {
		var e error
		a, e = service.Lookup(t, t.Now, ds)
		store.Must(e)
		switch op {
		case "prepare":
			if !h.allow("auth:"+network(r), 20) {
				code = "rate_limit"
				return
			}
			if body.Generation != a.Generation {
				code = "session_changed"
				return
			}
			code = service.Prepare(t, a, body.Operation, id, service.Digest(token))
		case "activate":
			if !h.allow("activate:"+network(r), 20) {
				code = "rate_limit"
			}
		case "recover":
			service.Recover(t, ds)
		case "sign-out":
			h.S.SignOut(t, a, body.Generation)
			if a.Generation == body.Generation {
				a = service.Session{}
			}
		default:
			code = "invalid_request"
		}
	})
	if err != nil {
		fail(w, 503, "unavailable")
		return
	}
	if code == "" && op == "activate" {
		a, code = h.S.Activate(a, body, names[prefix+body.Attempt], network(r))
	}
	if code != "" {
		status := 400
		if code == "account_limit" || code == "rate_limit" || code == "busy" {
			status = 429
		}
		fail(w, status, code)
		return
	}
	if op == "prepare" {
		cookie(w, prefix+id, token)
		reply(w, 200, object{"attempt": id})
		return
	}
	for name, d := range names {
		if d != a.Digest {
			cookie(w, name, "")
		}
	}
	reply(w, 200, a)
}
