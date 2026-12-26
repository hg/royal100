package main

import (
	"context"
	"flag"
	"log"
	"net/http"
	"net/netip"
	"os"
	"os/exec"
	"os/signal"
	"royal100/internal/rules"
	"royal100/internal/service"
	"royal100/internal/store"
	"royal100/internal/transport"
	"syscall"
	"time"
)

var buildID = "local"

func main() {
	addr := flag.String("listen", "127.0.0.1:8081", "loopback listener")
	origin := flag.String("origin", "https://royalchess100.com", "public origin")
	dbpath := flag.String("database", "royal100.db", "SQLite file")
	worker := flag.String("worker", "../engine/royal100", "native executable")
	local := flag.Bool("local", false, "use an isolated development clock")
	flag.Parse()
	listener, err := netip.ParseAddrPort(*addr)
	if err != nil || !listener.Addr().IsLoopback() {
		log.Fatal("expected a loopback listener")
	}
	if !*local {
		if err := exec.Command("chronyc", "waitsync", "60").Run(); err != nil {
			log.Fatal("clock synchronization failed: ", err)
		}
	}
	start := time.Now()
	p, err := rules.Open(*worker, buildID, 5*time.Second)
	if err != nil {
		log.Fatal(err)
	}
	defer p.Close()
	db, err := store.Open(*dbpath)
	if err != nil {
		p.Close()
		log.Fatal(err)
	}
	s, err := service.New(db, p, nil)
	if err != nil {
		p.Close()
		log.Fatal(err)
	}
	defer s.Close()
	h := transport.New(s, *origin)
	if err = s.Start(); err != nil {
		s.Close()
		p.Close()
		log.Fatal("recovery failed: ", err)
	}
	mux := http.NewServeMux()
	recovery := time.Since(start)
	mux.HandleFunc("GET /ready", func(w http.ResponseWriter, r *http.Request) {
		if s.Failed.Load() {
			http.Error(w, "failed", 503)
			return
		}
		var reviews int
		if err := db.Reader.QueryRowContext(r.Context(), "SELECT count(*) FROM games WHERE status='review'").Scan(&reviews); err != nil {
			http.Error(w, "storage unavailable", 503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(store.JSON(map[string]any{"buildId": buildID, "schema": 1, "busy": s.BusyCount.Load(), "replacements": p.Replacements.Load(),
			"recoveryMs": recovery.Milliseconds(), "queue": s.QueueDepth(), "reviews": reviews, "maxDeadlineDelayUs": s.MaxDeadlineDelay.Load()}))
	})
	mux.Handle("/", h.Handler())
	srv := &http.Server{Addr: *addr, Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, MaxHeaderBytes: 16384}
	signals, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() { <-signals.Done(); srv.Close() }()
	log.Printf("ready build=%s schema=1 recovery=%s listener=%s", buildID, recovery, *addr)
	if err = srv.ListenAndServe(); err != http.ErrServerClosed {
		s.Close()
		p.Close()
		log.Fatal(err)
	}
}
