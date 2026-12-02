package main

import (
	"context"
	"errors"
	"faultline/internal/lab"
	"fmt"
	"github.com/jackc/pgx/v5/pgxpool"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

var version = "development"

func env(k, v string) string {
	if s := os.Getenv(k); s != "" {
		return s
	}
	return v
}
func main() {
	if len(os.Args) != 2 {
		log.Fatal("usage: faultline migrate | api | scheduler | worker | prune")
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	mode := os.Args[1]
	shutdown, err := lab.Tracing(ctx, mode)
	if err != nil {
		log.Fatal(err)
	}
	defer shutdown(context.Background())
	cfg, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal("invalid DATABASE_URL")
	}
	cfg.ConnConfig.Tracer = lab.DatabaseTracer{}
	cfg.MaxConns = 8
	cfg.ConnConfig.ConnectTimeout = time.Second * 2
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	s := lab.Store{DB: db, Lease: 1500 * time.Millisecond, Limit: 1000}
	if mode == "migrate" {
		if err = lab.Migrate(ctx, db, "migrations"); err != nil {
			log.Fatal(err)
		}
		return
	}
	if mode == "prune" {
		_, err = db.Exec(ctx, `DELETE FROM experiments WHERE completed_at<now()-interval '30 days' AND NOT EXISTS(SELECT FROM faults WHERE experiment=experiments.id AND ended_at IS NULL)`)
		if err != nil {
			log.Fatal(err)
		}
		_, err = db.Exec(ctx, `DELETE FROM jobs WHERE experiment IS NULL AND status IN ('succeeded','dead_lettered','cancelled') AND updated_at<now()-interval '30 days'`)
		if err != nil {
			log.Fatal(err)
		}
		return
	}
	if mode == "worker" {
		id := env("WORKER_ID", "worker-a")
		cap, err := strconv.Atoi(env("WORKER_CAPACITY", "2"))
		if err != nil || cap < 1 || cap > 16 {
			log.Fatal("invalid capacity")
		}
		if err = s.Work(ctx, id, cap); err != nil {
			log.Fatal(err)
		}
		return
	}
	catalog, err := lab.Catalog("data/workloads")
	if err != nil {
		log.Fatal(err)
	}
	engine := lab.Engine{Store: s, Catalog: catalog, Version: env("CODE_VERSION", version), Proxy: os.Getenv("TOXIPROXY_URL"), Host: env("LAB_HOST", "local")}
	switch mode {
	case "scheduler":
		t := time.NewTicker(30 * time.Millisecond)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
			for _, fn := range []func(context.Context) error{s.Reap, engine.FaultTick, engine.Tick} {
				op, done := context.WithTimeout(ctx, 3*time.Second)
				err := fn(op)
				done()
				if err != nil && ctx.Err() == nil {
					log.Printf("scheduler: %v", err)
				}
			}
		}
	case "api":
		token := os.Getenv("OPERATOR_TOKEN")
		if len(token) < 16 {
			log.Fatal("set OPERATOR_TOKEN to at least 16 characters")
		}
		server := http.Server{Addr: env("LISTEN", "127.0.0.1:8787"), Handler: engine.Handler(token), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 45 * time.Second}
		go func() {
			<-ctx.Done()
			c, done := context.WithTimeout(context.Background(), 3*time.Second)
			defer done()
			server.Shutdown(c)
		}()
		fmt.Println("Faultline listening on", server.Addr)
		if err = server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	default:
		log.Fatal("unknown mode")
	}
}
