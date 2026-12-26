// Package rules leases interchangeable native adjudicators. The caller never
// sends UCI, history or an untrusted client position to the worker.
package rules

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

const Start = "rnbskqtbnr/pppppppppp/55/55/55/55/55/55/PPPPPPPPPP/RNBSKQTBNR w KQkq Ss - 0 1"

type Pending struct {
	Before  string `json:"before"`
	Capture string `json:"capture"`
}
type Position struct {
	Fen     string   `json:"fen"`
	Pending *Pending `json:"pending"`
}
type Result struct {
	State  string `json:"state"`
	Side   string `json:"side,omitempty"`
	Reason string `json:"reason"`
}
type Record struct {
	Action    string `json:"action"`
	Moving    string `json:"moving,omitempty"`
	Captured  string `json:"captured,omitempty"`
	Promotion string `json:"promotion,omitempty"`
	Castle    string `json:"castle,omitempty"`
}
type State struct {
	Position
	Turn      string   `json:"turn"`
	HalfMoves int      `json:"halfMoves"`
	Checkers  []string `json:"checkers"`
	Legal     []string `json:"legal,omitempty"`
	Result    *Result  `json:"result"`
	Record    *Record  `json:"record"`
}
type Request struct {
	Position Position `json:"position"`
	Action   string   `json:"action,omitempty"`
}
type Reply struct {
	State State  `json:"state"`
	Code  string `json:"code"`
	ID    string `json:"id"`
}
type Client interface {
	Call(context.Context, Request) (Reply, error)
}

type process struct {
	generation uint64
	cmd        *exec.Cmd
	stdin      io.WriteCloser
	stdout     *bufio.Scanner
}

func (p *process) close() {
	if p.cmd != nil {
		p.stdin.Close()
		p.cmd.Process.Kill()
		p.cmd.Wait()
		*p = process{}
	}
}
func (p *process) read(v any) error {
	if !p.stdout.Scan() {
		return fmt.Errorf("rules worker ended: %v", p.stdout.Err())
	}
	return json.Unmarshal(p.stdout.Bytes(), v)
}

type Pool struct {
	path, build  string
	timeout      time.Duration
	available    chan *process
	mu           sync.RWMutex
	closed       bool
	counter      atomic.Uint64
	generations  atomic.Uint64
	Replacements atomic.Uint64
}

func Open(path, build string, timeout time.Duration) (*Pool, error) {
	pool := &Pool{path: path, build: build, timeout: timeout, available: make(chan *process, 2)}
	for range cap(pool.available) {
		p := new(process)
		if err := pool.start(p); err != nil {
			pool.Close()
			return nil, err
		}
		pool.available <- p
	}
	return pool, nil
}
func (s *Pool) start(p *process) error {
	cmd := exec.Command(s.path, "--rules")
	cmd.Stderr = os.Stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	*p = process{s.generations.Add(1), cmd, in, bufio.NewScanner(out)}
	var hello struct {
		Protocol int
		BuildID  string
		Ready    bool
	}
	timer := time.AfterFunc(s.timeout, func() { cmd.Process.Kill() })
	err = p.read(&hello)
	if !timer.Stop() || err != nil || hello.Protocol != 1 || hello.BuildID != s.build || !hello.Ready {
		p.close()
		return fmt.Errorf("incompatible rules worker (expected %s, received %s): %v", s.build, hello.BuildID, err)
	}
	return nil
}
func (s *Pool) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	for len(s.available) > 0 {
		(<-s.available).close()
	}
}
func (s *Pool) Call(ctx context.Context, r Request) (Reply, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.closed {
		return Reply{}, errors.New("closed pool")
	}
	var p *process
	select {
	case <-ctx.Done():
		return Reply{}, ctx.Err()
	case p = <-s.available:
	}
	defer func() { s.available <- p }()
	if p.cmd == nil {
		if err := s.start(p); err != nil {
			return Reply{}, err
		}
	}
	id := strconv.FormatUint(s.counter.Add(1), 10)
	op := "inspect"
	if r.Action != "" {
		op = "apply"
	}
	req := struct {
		Request
		ID string `json:"id"`
		Op string `json:"op"`
	}{r, id, op}
	ctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	proc := p.cmd.Process
	stop := context.AfterFunc(ctx, func() { proc.Kill() })
	var reply Reply
	err := json.NewEncoder(p.stdin).Encode(req)
	if err == nil {
		err = p.read(&reply)
	}
	b := reply.State
	valid := b.Fen != "" && (b.Turn == "white" || b.Turn == "black") && b.Checkers != nil && b.Legal != nil &&
		(b.Result != nil) == (len(b.Legal) == 0) && (r.Action == "" || b.Record != nil && b.Record.Action == r.Action)
	if !stop() || err != nil || reply.ID != id || !(reply.Code == "illegal_action" && op == "apply" || reply.Code == "" && valid) {
		generation := p.generation
		p.close()
		s.Replacements.Add(1)
		return Reply{}, fmt.Errorf("build=%s worker=%d invalid reply %s: %v (%v)", s.build, generation, id, err, ctx.Err())
	}
	return reply, nil
}
