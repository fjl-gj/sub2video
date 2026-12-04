package main

import (
	"context"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/db"
	"github.com/sbu2video/backend/internal/mail"
	"github.com/sbu2video/backend/internal/redisx"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
	"github.com/sbu2video/backend/internal/worker"
)

func main() {
	migrateOnly := flag.Bool("migrate-only", false, "apply database migrations and exit without starting services or seeding data")
	flag.Parse()
	if flag.NArg() != 0 {
		log.Fatal("unexpected positional arguments")
	}
	cfg := config.Load()
	if err := config.Validate(cfg); err != nil {
		log.Fatalf("configuration rejected: %v", err)
	}
	ctx := context.Background()

	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("postgres: %v", err)
	}
	defer pool.Close()
	if *migrateOnly {
		// Explicit release migrations must also work when the long-running
		// service deliberately uses SkipBootstrap. Nothing below may run here:
		// no seeds, Redis, upload directories, object storage, Worker, or HTTP.
		if err := db.Migrate(ctx, pool); err != nil {
			log.Fatalf("migrate: %v", err)
		}
		log.Print("database migrations complete; no services or seeds started")
		return
	}

	if cfg.SkipBootstrap {
		log.Printf("database bootstrap skipped: using existing schema and configuration")
	} else if err := db.Migrate(ctx, pool); err != nil {
		log.Fatalf("migrate: %v", err)
	}

	if err := store.EnsureUploadDir(cfg.UploadDir); err != nil {
		log.Fatalf("upload dir: %v", err)
	}

	rdb, err := redisx.Connect(ctx, cfg.RedisURL)
	if err != nil {
		log.Fatalf("redis: %v", err)
	}
	defer rdb.Close()

	st := store.New(pool)
	if !cfg.SkipBootstrap {
		if err := st.SeedBasics(ctx); err != nil {
			log.Fatalf("seed: %v", err)
		}
		if err := st.SeedCreationCatalog(ctx); err != nil {
			log.Fatalf("seed creation catalog: %v", err)
		}
		if cfg.SeedDemo {
			if err := ensureDemoUser(ctx, st, cfg); err != nil {
				log.Fatalf("seed user: %v", err)
			}
		}
		if cfg.PromoteAdminEmail != "" {
			if err := st.PromoteUserRole(ctx, cfg.PromoteAdminEmail, "admin"); err != nil {
				log.Printf("promote admin %s: %v", cfg.PromoteAdminEmail, err)
			}
		}
	}

	mailSvc := &mail.Service{Store: st, Redis: rdb}
	authSvc := auth.NewService(st, cfg)
	authSvc.Mail = mailSvc

	workerCtx, workerCancel := context.WithCancel(context.Background())
	defer workerCancel()
	workerDone := worker.Start(workerCtx, st, cfg, 4*time.Second)
	imageWorkerDone := worker.StartImages(workerCtx, st, cfg, 4*time.Second)
	trashWorkerDone := worker.StartTrash(workerCtx, st, cfg, 15*time.Second)

	r := server.NewRouter(cfg, st, authSvc, mailSvc)

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           r,
		ReadHeaderTimeout: 15 * time.Second,
		ReadTimeout:       90 * time.Second,
		WriteTimeout:      120 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		log.Printf("sub2video api listening on %s", cfg.Addr)
		if cfg.AutoDLToken == "" {
			log.Printf("autodl environment fallback is empty; supplier credentials are resolved from administrator configuration")
		}
		obj := st.LoadObjectStore(ctx, cfg)
		if !obj.Configured() {
			log.Printf("object storage not configured: image tasks wait before submission and completed upstream tasks wait for durable delivery")
		} else if err := obj.EnsureBucket(ctx); err != nil {
			log.Printf("object storage ensure bucket: %v", err)
		} else {
			log.Printf("object storage ready: provider=%s", obj.Provider())
		}
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("listen: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop
	workerCancel()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
	select {
	case <-workerDone:
	case <-shutdownCtx.Done():
		log.Printf("provider worker shutdown: %v", shutdownCtx.Err())
	}
	select {
	case <-imageWorkerDone:
	case <-shutdownCtx.Done():
		log.Print("image worker shutdown deadline reached")
	}
	select {
	case <-trashWorkerDone:
	case <-shutdownCtx.Done():
		log.Print("trash worker shutdown deadline reached")
	}
}

func ensureDemoUser(ctx context.Context, st *store.Store, cfg config.Config) error {
	n, err := st.CountUsers(ctx)
	if err != nil {
		return err
	}
	if n > 0 {
		return nil
	}
	authSvc := auth.NewService(st, cfg)
	_, user, err := authSvc.Register(ctx, cfg.SeedEmail, cfg.SeedPassword, "林默", "")
	if err != nil {
		return err
	}
	if _, err = st.Pool.Exec(ctx, `UPDATE workspaces SET name = '李维工作室' WHERE user_id = $1`, user.ID); err != nil {
		return err
	}
	initBal := 256.0
	if v, _ := st.GetSetting(ctx, "initial_balance"); v != "" {
		if f, err2 := strconv.ParseFloat(v, 64); err2 == nil && f >= 0 {
			initBal = f
		}
	}
	if _, err = st.Pool.Exec(ctx, `UPDATE wallets SET balance = $1 WHERE user_id = $2`, initBal, user.ID); err != nil {
		return err
	}
	log.Printf("seeded demo user %s (balance %.2f)", cfg.SeedEmail, initBal)
	return nil
}
