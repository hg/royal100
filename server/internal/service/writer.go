package service

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"github.com/mattn/go-sqlite3"
	"log"
	"royal100/internal/deadlines"
	"royal100/internal/match"
	"royal100/internal/rules"
	"royal100/internal/store"
	"sync"
	"sync/atomic"
	"time"
)

func Token(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

const (
	Shared = iota
	Play
	Durable
)

var Busy = errors.New("busy")
var Closed = errors.New("unavailable")

type work struct {
	run     func(*store.Tx)
	expires int64
	done    chan error
}
type Service struct {
	DB      *store.DB
	Workers rules.Client
	Now     func() int64
	// Owned exclusively by the writer. Publish callbacks run after commit,
	// before the next job. They may enqueue messages, never write to a socket.
	Games            map[string]match.State
	Views            map[string]Membership
	starting         map[string]bool
	Revoke           func(*store.Tx, string)
	Aliases          map[string]string
	hashing          chan struct{}
	Publish          func(match.State, match.State)
	PublishPresence  func(game match.State, account string)
	Notify           func(string, Outcome)
	Rotate           func()
	Window, previous string
	rotated          int64
	timer            *deadlines.Timer
	ctx              context.Context
	cancel           context.CancelFunc
	wg               sync.WaitGroup
	mu               sync.Mutex
	queues           [3][]work
	wake             chan struct{}
	space            chan struct{}
	cursor           int
	Failed           atomic.Bool
	BusyCount        atomic.Uint64
	MaxDeadlineDelay atomic.Int64
	pending          map[string][]match.Receipt
	jobs             chan job
	active           map[string]bool
	recovering       int64
}

func New(db *store.DB, workers rules.Client, now func() int64) (*Service, error) {
	timer, err := deadlines.New()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	if now == nil {
		now = func() int64 { return time.Now().UnixMicro() }
	}
	s := &Service{DB: db, Workers: workers, Now: now, timer: timer, Games: map[string]match.State{}, ctx: ctx, cancel: cancel,
		Aliases: map[string]string{}, Views: map[string]Membership{}, starting: map[string]bool{}, hashing: make(chan struct{}, 2),
		wake: make(chan struct{}, 1), space: make(chan struct{}), pending: map[string][]match.Receipt{}, active: map[string]bool{}, jobs: make(chan job, 512),
		Window: Token(16), rotated: deadlines.Boot()}
	return s, nil
}
func (s *Service) Close() { s.cancel(); s.wg.Wait(); s.timer.Close(); s.DB.Close() }
func (s *Service) Start() error {
	if err := s.recoverGames(); err != nil {
		return err
	}
	s.timer.Set("cleanup", deadlines.Boot()+60e6)
	s.timer.Set("rotate", s.rotated+300e6)
	s.timer.Arm()
	s.wg.Go(s.loop)
	for range 2 {
		s.wg.Go(s.validate)
	}
	return nil
}
func (s *Service) Write(class int, f func(*store.Tx)) error {
	w := work{run: f, done: make(chan error, 1)}
	if class != Durable {
		w.expires = deadlines.Boot() + 50000
	}
	for {
		s.mu.Lock()
		if s.ctx.Err() != nil {
			s.mu.Unlock()
			return Closed
		}
		n := len(s.queues[0]) + len(s.queues[1]) + len(s.queues[2])
		if n < 32 && (class == Durable && n-len(s.queues[Play]) < 28 || class == Play && n-len(s.queues[Durable]) < 24 || class == Shared && len(s.queues[Shared]) < 20 && n-len(s.queues[Durable]) < 24 && n-len(s.queues[Play]) < 28) {
			s.queues[class] = append(s.queues[class], w)
			s.mu.Unlock()
			select {
			case s.wake <- struct{}{}:
			default:
			}
			// A callback may still be writing the caller's result during
			// shutdown. Only the owner can complete or reject an enqueued job.
			return <-w.done
		}
		space := s.space
		s.mu.Unlock()
		if class != Durable {
			s.BusyCount.Add(1)
			return Busy
		}
		select {
		case <-space:
		case <-s.ctx.Done():
			return Closed
		}
	}
}
func (s *Service) QueueDepth() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.queues[0]) + len(s.queues[1]) + len(s.queues[2])
}
func (s *Service) pop() (work, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for range 3 {
		i := s.cursor
		s.cursor = (s.cursor + 1) % 3
		if len(s.queues[i]) > 0 {
			w := s.queues[i][0]
			s.queues[i] = s.queues[i][1:]
			close(s.space)
			s.space = make(chan struct{})
			return w, true
		}
	}
	return work{}, false
}
func (s *Service) loop() {
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		for i, q := range s.queues {
			for _, w := range q {
				w.done <- Closed
			}
			s.queues[i] = nil
		}
	}()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-s.timer.Wake:
			s.alarm()
		default:
		}
		if w, ok := s.pop(); ok {
			w.done <- s.execute(w)
			continue
		}
		select {
		case <-s.ctx.Done():
			return
		case <-s.timer.Wake:
			s.alarm()
		case <-s.wake:
		}
	}
}
func (s *Service) execute(w work) (err error) {
	var tx *sql.Tx
	defer func() {
		if failure := recover(); failure != nil {
			if tx != nil {
				tx.Rollback()
			}
			s.Failed.Store(true)
			s.cancel()
			err = fmt.Errorf("storage failure: %v", failure)
			log.Print(err)
		}
	}()
	for {
		if w.expires != 0 && deadlines.Boot() >= w.expires {
			s.BusyCount.Add(1)
			return Busy
		}
		tx, err = s.DB.Writer.Begin()
		var sqlite sqlite3.Error
		if errors.As(err, &sqlite) && sqlite.Code == sqlite3.ErrBusy {
			select {
			case <-s.ctx.Done():
				return Closed
			case <-time.After(time.Millisecond):
				continue
			}
		}
		store.Must(err)
		break
	}
	if w.expires != 0 && deadlines.Boot() >= w.expires {
		tx.Rollback()
		s.BusyCount.Add(1)
		return Busy
	}
	t := &store.Tx{Tx: tx, Now: s.Now()}
	w.run(t)
	store.Must(tx.Commit())
	t.Publish()
	if s.recovering == 0 {
		s.timer.Arm()
	}
	return nil
}
