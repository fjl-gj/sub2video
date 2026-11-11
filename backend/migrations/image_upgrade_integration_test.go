package migrations

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestImageCanvasUpgradeFrom022PreservesVideoIntegration(t *testing.T) {
	if os.Getenv("SUB2VIDEO_RUN_INTEGRATION") != "1" || os.Getenv("SUB2VIDEO_TEST_DATABASE_URL") == "" {
		t.Skip("requires dedicated integration database")
	}
	cfg, err := pgxpool.ParseConfig(os.Getenv("SUB2VIDEO_TEST_DATABASE_URL"))
	if err != nil || !strings.Contains(strings.ToLower(cfg.ConnConfig.Database), "test") {
		t.Fatal("dedicated test database required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	admin, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	schemaName := fmt.Sprintf("image_upgrade_%d", time.Now().UnixNano())
	schema := pgx.Identifier{schemaName}.Sanitize()
	if _, err = admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer func() {
		cleanup, stop := context.WithTimeout(context.Background(), 10*time.Second)
		defer stop()
		if _, e := admin.Exec(cleanup, "DROP SCHEMA "+schema+" CASCADE"); e != nil {
			t.Error(e)
		}
	}()
	cfg.ConnConfig.RuntimeParams["search_path"] = schemaName
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	entries, err := files.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".sql") || entry.Name() >= "023_" {
			continue
		}
		raw, e := files.ReadFile(entry.Name())
		if e != nil {
			t.Fatal(e)
		}
		if _, e = pool.Exec(ctx, string(raw)); e != nil {
			t.Fatalf("apply %s: %v", entry.Name(), e)
		}
		if _, e = pool.Exec(ctx, `INSERT INTO schema_migrations(version)VALUES($1) ON CONFLICT(version) DO NOTHING`, strings.TrimSuffix(entry.Name(), ".sql")); e != nil {
			t.Fatal(e)
		}
	}
	if _, err = pool.Exec(ctx, `INSERT INTO users(id,public_id,email,password_hash) VALUES(1,'old_user','old@example.test','unused');INSERT INTO wallets(user_id,balance)VALUES(1,12.34);INSERT INTO generation_tasks(public_id,user_id,title,workflow,status,duration_sec,resolution,cost)VALUES('tsk_old',1,'old video','文生视频','running',5,'768P',0.25)`); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err = Apply(ctx, pool); err != nil {
			t.Fatal(err)
		}
	}
	var kind, status string
	var duration, canvases int
	var balance float64
	var paramsEmpty, resultsEmpty bool
	if err = pool.QueryRow(ctx, `SELECT task_kind,status,duration_sec,image_params='{}'::jsonb,image_results='[]'::jsonb,(SELECT balance::float8 FROM wallets WHERE user_id=1),(SELECT COUNT(*) FROM project_canvases) FROM generation_tasks WHERE public_id='tsk_old'`).Scan(&kind, &status, &duration, &paramsEmpty, &resultsEmpty, &balance, &canvases); err != nil {
		t.Fatal(err)
	}
	if kind != "video" || status != "running" || duration != 5 || !paramsEmpty || !resultsEmpty || balance != 12.34 || canvases != 0 {
		t.Fatal("image migration modified existing video or financial data")
	}
}
