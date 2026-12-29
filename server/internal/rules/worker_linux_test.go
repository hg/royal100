package rules

import (
	"context"
	"os"
	"syscall"
	"testing"
	"time"
)

func TestWorkerTimeoutAndReplacement(t *testing.T) {
	const path = "../../../engine/royal100"
	if _, err := os.Stat(path); os.IsNotExist(err) {
		t.Skip("make -C engine worker")
	}
	pool, err := Open(path, "local", 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	// Stop the first process and rotate both leases back in FIFO order.
	stalled := <-pool.available
	other := <-pool.available
	pool.available <- stalled
	pool.available <- other
	if err := stalled.cmd.Process.Signal(syscall.SIGSTOP); err != nil {
		t.Fatal(err)
	}
	req := Request{Position: Position{Fen: Start}}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if _, err := pool.Call(ctx, req); err == nil || ctx.Err() != context.DeadlineExceeded {
		t.Fatalf("stalled call: %v, context: %v", err, ctx.Err())
	}
	// Exercise both the unaffected worker and the replacement.
	for range 2 {
		reply, err := pool.Call(context.Background(), req)
		if err != nil || reply.State.Fen != Start || len(reply.State.Legal) == 0 {
			t.Fatalf("inspect after timeout: %+v, %v", reply, err)
		}
	}
	if pool.Replacements.Load() != 1 || pool.generations.Load() != 3 {
		t.Fatal("expected one replacement in the two-worker pool")
	}
}
