package service

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base32"
	"encoding/hex"
	"golang.org/x/crypto/argon2"
	"royal100/internal/store"
	"strings"
)

// A ten-character RFC 4648 base32 alias, stored in uppercase.
func Canonical(alias string) string { return strings.ToUpper(strings.TrimSpace(alias)) }
func alias() string {
	var b [7]byte
	rand.Read(b[:])
	return base32.StdEncoding.EncodeToString(b[:])[:10]
}
func Digest(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

type Session struct {
	Account    string `json:"-"`
	Digest     string `json:"-"`
	Alias      string `json:"alias"`
	Generation string `json:"generation"`
	Registered bool   `json:"registered"`
}
type Reader interface{ QueryRow(string, ...any) *sql.Row }

func Lookup(db Reader, now int64, digests []string) (Session, error) {
	for _, d := range digests {
		s := Session{Digest: d}
		err := db.QueryRow(`SELECT account,generation,alias,password IS NOT NULL FROM sessions JOIN accounts ON accounts.id=account WHERE digest=? AND revoked=0 AND expires>?`, d, now).Scan(&s.Account, &s.Generation, &s.Alias, &s.Registered)
		if err != sql.ErrNoRows {
			return s, err
		}
	}
	return Session{}, nil
}
func (a Session) Valid(t *store.Tx) bool {
	return a.Account == "" || t.Count("SELECT count(*) FROM sessions WHERE digest=? AND account=? AND generation=? AND expires>? AND revoked=0", a.Digest, a.Account, a.Generation, t.Now) == 1
}

type Auth struct {
	Operation  string `json:"operation"`
	Attempt    string `json:"attempt"`
	Alias      string `json:"alias"`
	Password   string `json:"password"`
	Generation string `json:"generation"`
}

func Prepare(t *store.Tx, a Session, op, id, digest string) string {
	if op != "guest" && op != "register" && op != "sign-in" || op == "guest" && a.Account != "" || op == "register" && a.Registered {
		return "invalid_operation"
	}
	if !a.Valid(t) {
		return "session_changed"
	}
	t.Exec("INSERT INTO session_attempts VALUES(?,?,?,?,?)", id, digest, a.Generation, op, t.Now+300e6)
	return ""
}
func (s *Service) revoke(t *store.Tx, a Session) {
	if a.Account == "" {
		return
	}
	t.Exec("UPDATE sessions SET revoked=1 WHERE digest=?", a.Digest)
	if s.Revoke != nil {
		s.Revoke(t, a.Generation)
	}
}
func (s *Service) SignOut(t *store.Tx, a Session, generation string) {
	if a.Generation == generation {
		s.revoke(t, a)
	}
}
func Recover(t *store.Tx, digests []string) {
	for _, d := range digests {
		t.Exec("DELETE FROM session_attempts WHERE digest=?", d)
	}
}
func (s *Service) Activate(a Session, input Auth, digest, network string) (Session, string) {
	var op string
	if err := s.DB.Reader.QueryRow("SELECT operation FROM session_attempts WHERE id=? AND digest=? AND previous=? AND expires>?", input.Attempt, digest, a.Generation, s.Now()).Scan(&op); err != nil {
		return a, "invalid_attempt"
	}
	target := a.Account
	var password []byte
	if op != "guest" {
		if len(input.Password) < 8 || len(input.Password) > 256 {
			return a, "invalid_credentials"
		}
		select {
		case s.hashing <- struct{}{}:
			defer func() { <-s.hashing }()
		default:
			return a, "busy"
		}
		salt := make([]byte, 16)
		if op == "sign-in" {
			if err := s.DB.Reader.QueryRow("SELECT id,password FROM accounts WHERE alias=?", Canonical(input.Alias)).Scan(&target, &password); err != nil || len(password) != 48 {
				return a, "invalid_credentials"
			}
			copy(salt, password)
		} else {
			rand.Read(salt)
		}
		hash := argon2.IDKey([]byte(input.Password), salt, 3, 64*1024, 2, 32)
		if op == "sign-in" && subtle.ConstantTimeCompare(password[16:], hash) != 1 {
			return a, "invalid_credentials"
		}
		password = append(salt, hash...)
	}
	result := a
	code := "invalid_attempt"
	err := s.Write(Shared, func(t *store.Tx) {
		if !a.Valid(t) || t.Count("SELECT count(*) FROM session_attempts WHERE id=? AND digest=? AND operation=? AND previous=? AND expires>?", input.Attempt, digest, op, a.Generation, t.Now) != 1 {
			return
		}
		t.Exec("DELETE FROM session_attempts WHERE id=?", input.Attempt)
		var name string
		if target == "" {
			if t.Count("SELECT count(*) FROM accounts WHERE created>?", t.Now-3600e6) >= 100 || t.Count("SELECT count(*) FROM accounts WHERE created>? AND network=?", t.Now-3600e6, network) >= 5 {
				code = "account_limit"
				return
			}
			target = Token(16)
			for {
				name = alias()
				if t.Count("SELECT count(*) FROM accounts WHERE alias=?", name) == 0 {
					break
				}
			}
			t.Exec("INSERT INTO accounts VALUES(?,?,?,?,?)", target, name, password, t.Now, network)
		} else if op == "register" {
			if t.Count("SELECT count(*) FROM accounts WHERE id=? AND password IS NULL", target) != 1 {
				code = "already_registered"
				return
			}
			name = a.Alias
			t.Exec("UPDATE accounts SET password=? WHERE id=?", password, target)
		} else {
			name = Canonical(input.Alias)
			if t.Count("SELECT count(*) FROM accounts WHERE id=? AND alias=? AND password=?", target, name, password) != 1 {
				code = "invalid_credentials"
				return
			}
		}
		s.revoke(t, a)
		result = Session{Account: target, Alias: name, Generation: Token(16), Registered: op != "guest", Digest: digest}
		t.Exec("INSERT INTO sessions VALUES(?,?,?,?,0)", digest, target, result.Generation, t.Now+400*86400e6)
		code = ""
	})
	if err != nil {
		if err == Busy {
			return a, "busy"
		}
		return a, "unavailable"
	}
	return result, code
}
