// Package deadlines provides a suspend-aware alarm. Only the service writer
// updates deadlines. Wakes are hints: it always rechecks the committed head.
package deadlines

import (
	"container/heap"
	"golang.org/x/sys/unix"
	"sync"
)

func Boot() int64 {
	var ts unix.Timespec
	if err := unix.ClockGettime(unix.CLOCK_BOOTTIME, &ts); err != nil {
		panic(err)
	}
	return ts.Nano() / 1000
}

type Entry struct {
	At    int64
	ID    string
	index int
}
type queue []*Entry

func (q queue) Len() int { return len(q) }
func (q queue) Less(i, j int) bool {
	return q[i].At < q[j].At || q[i].At == q[j].At && q[i].ID < q[j].ID
}
func (q queue) Swap(i, j int) { q[i], q[j] = q[j], q[i]; q[i].index = i; q[j].index = j }
func (q *queue) Push(x any)   { e := x.(*Entry); e.index = len(*q); *q = append(*q, e) }
func (q *queue) Pop() any     { last := len(*q) - 1; e := (*q)[last]; *q = (*q)[:last]; return e }

type Timer struct {
	fd      int
	entries map[string]*Entry
	q       queue
	Wake    chan struct{}
	done    chan struct{}
	wg      sync.WaitGroup
}

func New() (*Timer, error) {
	fd, err := unix.TimerfdCreate(unix.CLOCK_BOOTTIME, unix.TFD_CLOEXEC)
	if err != nil {
		return nil, err
	}
	t := &Timer{fd: fd, entries: map[string]*Entry{}, Wake: make(chan struct{}, 1), done: make(chan struct{})}
	t.wg.Go(func() {
		var buf [8]byte
		for {
			select {
			case <-t.done:
				return
			default:
			}
			_, err := unix.Read(fd, buf[:])
			if err == unix.EINTR {
				continue
			}
			if err != nil {
				return
			}
			select {
			case <-t.done:
				return
			case t.Wake <- struct{}{}:
			default:
			}
		}
	})
	return t, nil
}
func (t *Timer) Set(id string, at int64) {
	if old := t.entries[id]; old != nil {
		heap.Remove(&t.q, old.index)
		delete(t.entries, id)
	}
	if at != 0 {
		e := &Entry{ID: id, At: at}
		heap.Push(&t.q, e)
		t.entries[id] = e
	}
}
func (t *Timer) Due(now int64) []string {
	var ids []string
	for len(t.q) > 0 && t.q[0].At <= now {
		e := heap.Pop(&t.q).(*Entry)
		delete(t.entries, e.ID)
		ids = append(ids, e.ID)
	}
	return ids
}
func (t *Timer) arm(at int64) {
	value := unix.ItimerSpec{Value: unix.NsecToTimespec(at * 1000)}
	if err := unix.TimerfdSettime(t.fd, unix.TFD_TIMER_ABSTIME, &value, nil); err != nil {
		panic(err)
	}
}
func (t *Timer) Arm() {
	if len(t.q) > 0 {
		t.arm(t.q[0].At)
	} else {
		t.arm(0)
	}
}
func (t *Timer) Close() { close(t.done); t.arm(1); t.wg.Wait(); unix.Close(t.fd) }
