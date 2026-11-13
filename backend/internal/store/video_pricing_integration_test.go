package store

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"sync"
	"testing"
	"time"
)

func TestVideoNewOrderBlocksPricingEditsUntilBillingSnapshotCommitsIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	textMode, _, _, modelID := testCatalogIDs(t, env)
	user := newIntegrationUser(t, env, 10)
	if _, err := env.pool.Exec(env.ctx, `UPDATE supplier_cost_rules SET price_per_sec_peak=0.04,price_per_sec_offpeak=0.04`); err != nil {
		t.Fatal(err)
	}
	cfg := DefaultVideoPricingSettings()
	cfg.Enabled = true
	cfg, err := env.store.SaveVideoPricingSettings(env.ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	request := seededDirectRequest(textMode, modelID)
	request.Resolution = "480P"
	route, err := env.store.ResolveDirectRoute(env.ctx, request)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(env.ctx, 10*time.Second)
	defer cancel()
	entered, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	defer releaseOnce.Do(func() { close(release) })
	taskDone := make(chan error, 1)
	expected := 0.24
	go func() {
		_, err := env.store.CreateTaskDirect(ctx, user.ID, DirectTaskInput{
			DirectRouteRequest: request, ClientRequestID: "pricing-lock-order", Prompt: "并发价格更新", ExpectedTotal: &expected,
			Preflight: func(ctx context.Context, _ *Store, _ *ResolvedRoute) error {
				close(entered)
				select {
				case <-release:
					return nil
				case <-ctx.Done():
					return ctx.Err()
				}
			},
		})
		taskDone <- err
	}()
	select {
	case <-entered:
	case err := <-taskDone:
		t.Fatalf("new order failed before pricing barrier: %v", err)
	case <-ctx.Done():
		t.Fatal("new order did not reach pricing barrier")
	}
	saved, costSaved := make(chan error, 1), make(chan error, 1)
	cfg.DefaultMultiplier = 2
	go func() {
		_, err := env.store.SaveVideoPricingSettings(ctx, cfg)
		saved <- err
	}()
	go func() {
		_, err := env.store.UpsertSupplierCostRule(ctx, SupplierCostRule{ExecutionID: route.Offering.ID, Resolution: "480P", PeakPerSecond: 0.05, OffpeakPerSecond: 0.05, Currency: "CNY"})
		costSaved <- err
	}()
	// Inspect actual lock waiters rather than relying on a timing-only sleep.
	for {
		var waiters int
		if err := env.pool.QueryRow(ctx, `SELECT COUNT(*) FROM pg_locks WHERE locktype='advisory' AND mode='ExclusiveLock' AND NOT granted AND objid=hashtext('sub2video:video-pricing')::oid`).Scan(&waiters); err != nil {
			t.Fatal(err)
		}
		if waiters >= 2 {
			break
		}
		select {
		case err := <-saved:
			t.Fatalf("multiplier changed before original billing committed: %v", err)
		case err := <-costSaved:
			t.Fatalf("procurement changed before original billing committed: %v", err)
		case <-ctx.Done():
			t.Fatal("pricing edits did not wait on the shared billing lock")
		case <-time.After(10 * time.Millisecond):
		}
	}
	releaseOnce.Do(func() { close(release) })
	for _, result := range []<-chan error{taskDone, saved, costSaved} {
		select {
		case err := <-result:
			if err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal("pricing lock did not release after billing commit")
		}
	}
	var amount, cost, k float64
	if err := env.pool.QueryRow(env.ctx, `SELECT cost::float8,(cost_snapshot->>'costPerSecond')::float8,(retail_snapshot->>'multiplier')::float8 FROM generation_tasks WHERE user_id=$1 AND client_request_id='pricing-lock-order'`, user.ID).Scan(&amount, &cost, &k); err != nil {
		t.Fatal(err)
	}
	if amount != 0.24 || cost != 0.04 || k != 1.2 {
		t.Fatalf("order combined different pricing versions: amount=%v cost=%v multiplier=%v", amount, cost, k)
	}
	newTotal := 0.5
	created, err := env.store.CreateTaskDirect(env.ctx, user.ID, DirectTaskInput{DirectRouteRequest: request, ClientRequestID: "pricing-after-lock-order", Prompt: "更新后确认", ExpectedTotal: &newTotal})
	if err != nil || created.Task.Cost != newTotal {
		t.Fatalf("next order did not observe completed edits: result=%+v err=%v", created, err)
	}
}

func TestVideoPricingSettingsCASAndModelValidationIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	_, _, _, modelID := testCatalogIDs(t, env)
	cfg, err := env.store.GetVideoPricingSettings(env.ctx)
	if err != nil || cfg.Enabled || cfg.Revision != 0 || cfg.DefaultMultiplier != 1.2 {
		t.Fatalf("missing settings defaults: %+v err=%v", cfg, err)
	}
	invalid := cfg
	invalid.ModelOverrides = []VideoPricingModelOverride{{ModelID: "missing_model", Multiplier: 1.5}}
	if _, err := env.store.SaveVideoPricingSettings(env.ctx, invalid); !errors.Is(err, ErrInvalidVideoPricing) {
		t.Fatalf("unknown model accepted: %v", err)
	}
	invalid = cfg
	invalid.DefaultMultiplier = 1.00001
	if _, err := env.store.SaveVideoPricingSettings(env.ctx, invalid); !errors.Is(err, ErrInvalidVideoPricing) {
		t.Fatalf("invalid coefficient accepted: %v", err)
	}
	cfg.Enabled = true
	cfg.ModelOverrides = []VideoPricingModelOverride{{ModelID: modelID, Multiplier: 1.2345}}
	start := make(chan struct{})
	results := make(chan error, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			_, err := env.store.SaveVideoPricingSettings(env.ctx, cfg)
			results <- err
		}()
	}
	close(start)
	wg.Wait()
	close(results)
	saved, conflicts := 0, 0
	for err := range results {
		switch {
		case err == nil:
			saved++
		case errors.Is(err, ErrVideoPricingConflict):
			conflicts++
		default:
			t.Fatalf("unexpected concurrent save error: %v", err)
		}
	}
	if saved != 1 || conflicts != 1 {
		t.Fatalf("CAS must serialize initial insert: saved=%d conflicts=%d", saved, conflicts)
	}
	got, err := env.store.GetVideoPricingSettings(env.ctx)
	if err != nil || got.Revision != 1 || !got.Enabled || len(got.ModelOverrides) != 1 || got.ModelOverrides[0].Multiplier != 1.2345 {
		t.Fatalf("persisted config differs from saved revision: %+v err=%v", got, err)
	}
	got.DefaultMultiplier = 1.3
	next, err := env.store.SaveVideoPricingSettings(env.ctx, got)
	if err != nil || next.Revision != 2 {
		t.Fatalf("next CAS save failed: %+v err=%v", next, err)
	}
	if _, err := env.store.SaveVideoPricingSettings(env.ctx, got); !errors.Is(err, ErrVideoPricingConflict) {
		t.Fatalf("stale revision overwrote current config: %v", err)
	}
}

func TestVideoDynamicCatalogWithoutFixedRetailIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	textMode, _, multiMode, modelID := testCatalogIDs(t, env)
	cfg := DefaultVideoPricingSettings()
	cfg.Enabled = true
	cfg.ModelOverrides = []VideoPricingModelOverride{{ModelID: modelID, Multiplier: 1.2345}}
	cfg, err := env.store.SaveVideoPricingSettings(env.ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE retail_price_rules SET status='disabled'`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE supplier_cost_rules SET price_per_sec_peak=0.04,price_per_sec_offpeak=0.03`); err != nil {
		t.Fatal(err)
	}
	catalog, err := env.store.ListClientCreationCatalog(env.ctx)
	if err != nil || len(catalog.Models) != 1 || len(catalog.Carriers) != 1 {
		t.Fatalf("dynamic catalog incorrectly requires fixed retail: %+v err=%v", catalog, err)
	}
	if id, err := env.store.recommendedModelID(env.ctx, textMode); err != nil || id != modelID {
		t.Fatalf("dynamic recommendation missing: id=%q err=%v", id, err)
	}
	options, err := env.store.ResolveCreationOptions(env.ctx, multiMode, modelID)
	if err != nil || !options.SupportsGeneratedAudio || !slices.Contains(options.Resolutions, "480P") || slices.Contains(options.Resolutions, "960P") {
		t.Fatalf("dynamic options must include priced combinations only: %+v err=%v", options, err)
	}
	// Register a genuine 960P cost only in the isolated test schema. There is
	// deliberately no matching legacy fixed retail rule.
	if _, err := env.pool.Exec(env.ctx, `INSERT INTO supplier_cost_rules(public_id,execution_id,resolution,generate_audio,price_per_sec_peak,price_per_sec_offpeak,currency,version,status) SELECT 'test_u30_960',id,'960P',FALSE,0.09,0.08,'CNY','test-v1','active' FROM supplier_executions WHERE workflow_code='minimax_h3_zm_u30'`); err != nil {
		t.Fatal(err)
	}
	options, err = env.store.ResolveCreationOptions(env.ctx, multiMode, modelID)
	if err != nil || !slices.Contains(options.Resolutions, "960P") {
		t.Fatalf("dynamic U30 capability incorrectly requires fixed retail: %+v err=%v", options, err)
	}
	request := seededDirectRequest(textMode, modelID)
	request.Resolution = "480P"
	route, err := env.store.ResolveDirectRoute(env.ctx, request)
	if err != nil {
		t.Fatal(err)
	}
	want := 0.0494
	if route.CostPeriod == "offpeak" {
		want = 0.037
	}
	if route.Retail.PricePerSecond != want || route.MultiplierSource != "model" || route.PricingRevision != cfg.Revision {
		t.Fatalf("dynamic override price wrong: route=%+v retail=%+v", route, route.Retail)
	}
	price, available, err := env.store.CheapestAvailableRetailPrice(env.ctx)
	if err != nil || !available || price != want {
		t.Fatalf("overview must use matching dynamic price: price=%v available=%t err=%v", price, available, err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE supplier_cost_rules SET currency='USD'`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.ResolveDirectRoute(env.ctx, request); err == nil {
		t.Fatal("non-CNY execution must never be quoted as CNY")
	}
	catalog, err = env.store.ListClientCreationCatalog(env.ctx)
	if err != nil || len(catalog.Models) != 0 || len(catalog.Carriers) != 0 {
		t.Fatalf("non-CNY costs leaked into catalog: %+v err=%v", catalog, err)
	}
	if _, err := env.store.ResolveCreationOptions(env.ctx, textMode, modelID); err == nil {
		t.Fatal("non-CNY costs leaked into options")
	}
	if _, err := env.store.recommendedModelID(env.ctx, textMode); err == nil {
		t.Fatal("non-CNY costs leaked into recommendation")
	}
	if _, available, err := env.store.CheapestAvailableRetailPrice(env.ctx); err != nil || available {
		t.Fatalf("non-CNY costs leaked into overview: available=%t err=%v", available, err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE supplier_cost_rules SET currency='CNY'`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE supplier_cost_rules SET price_per_sec_peak=99999999,price_per_sec_offpeak=99999999`); err != nil {
		t.Fatal(err)
	}
	catalog, err = env.store.ListClientCreationCatalog(env.ctx)
	if err != nil || len(catalog.Models) != 0 || len(catalog.Carriers) != 0 {
		t.Fatalf("unrepresentable sale price leaked into catalog: %+v err=%v", catalog, err)
	}
	if _, err := env.store.ResolveDirectRoute(env.ctx, request); !errors.Is(err, ErrInvalidVideoPricing) {
		t.Fatalf("unrepresentable sale price accepted by routing: %v", err)
	}
	if _, err := env.store.ResolveCreationOptions(env.ctx, textMode, modelID); err == nil {
		t.Fatal("unrepresentable sale price leaked into options")
	}
	if _, err := env.store.recommendedModelID(env.ctx, textMode); err == nil {
		t.Fatal("unrepresentable sale price leaked into recommendation")
	}
	if _, available, err := env.store.CheapestAvailableRetailPrice(env.ctx); err != nil || available {
		t.Fatalf("unrepresentable sale price leaked into overview: available=%t err=%v", available, err)
	}
	cfg.Enabled = false
	if _, err := env.store.SaveVideoPricingSettings(env.ctx, cfg); err != nil {
		t.Fatal(err)
	}
	catalog, err = env.store.ListClientCreationCatalog(env.ctx)
	if err != nil || len(catalog.Models) != 0 {
		t.Fatalf("disabled config must require fixed retail again: %+v err=%v", catalog, err)
	}
}

func TestVideoDynamicConfirmedAmountSnapshotsReplayAndRefundIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	textMode, _, _, modelID := testCatalogIDs(t, env)
	user := newIntegrationUser(t, env, 10)
	request := seededDirectRequest(textMode, modelID)
	request.Resolution = "480P"
	legacy, err := env.store.CreateTaskDirect(env.ctx, user.ID, DirectTaskInput{DirectRouteRequest: request, ClientRequestID: "video-before-markup", Prompt: "固定价历史任务"})
	if err != nil || legacy.Task.Cost != 0.1 {
		t.Fatalf("legacy task setup: result=%+v err=%v", legacy, err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE supplier_cost_rules SET price_per_sec_peak=0.04,price_per_sec_offpeak=0.04,version='before-cost-v1'`); err != nil {
		t.Fatal(err)
	}
	cfg := DefaultVideoPricingSettings()
	cfg.Enabled, cfg.DefaultMultiplier = true, 1.5
	cfg.ModelOverrides = []VideoPricingModelOverride{{ModelID: modelID, Multiplier: 1.2}}
	cfg, err = env.store.SaveVideoPricingSettings(env.ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	route, err := env.store.ResolveDirectRoute(env.ctx, request)
	if err != nil || route.Total != 0.24 {
		t.Fatalf("dynamic estimate: route=%+v err=%v", route, err)
	}
	if _, err := env.store.CreateTaskDirect(env.ctx, user.ID, DirectTaskInput{DirectRouteRequest: request, ClientRequestID: "missing-confirmed-total", Prompt: "缺少确认"}); !errors.Is(err, ErrVideoPriceChanged) {
		t.Fatalf("new dynamic task must require confirmed total: %v", err)
	}
	expected := route.Total
	input := DirectTaskInput{DirectRouteRequest: request, ClientRequestID: "video-markup-order", Prompt: "成本系数任务", ExpectedTotal: &expected}
	created, err := env.store.CreateTaskDirect(env.ctx, user.ID, input)
	if err != nil || created.Task.Cost != 0.24 || created.Balance != 9.66 {
		t.Fatalf("dynamic charge wrong: %+v err=%v", created, err)
	}
	var frozen string
	var unit float64
	var copiesMatch bool
	if err := env.pool.QueryRow(env.ctx, `SELECT t.retail_snapshot::text,t.price_per_sec::float8,t.retail_snapshot=o.retail_snapshot AND t.cost_snapshot=o.cost_snapshot AND t.execution_snapshot=o.execution_snapshot FROM generation_tasks t JOIN consumption_orders o ON o.task_id=t.id WHERE t.public_id=$1`, created.Task.ID).Scan(&frozen, &unit, &copiesMatch); err != nil {
		t.Fatal(err)
	}
	var snapshot map[string]any
	if err := json.Unmarshal([]byte(frozen), &snapshot); err != nil {
		t.Fatal(err)
	}
	if !copiesMatch || unit != 0.048 || snapshot["multiplier"] != 1.2 || snapshot["multiplierSource"] != "model" || snapshot["pricingRevision"] != float64(cfg.Revision) || snapshot["modelId"] != modelID || snapshot["costVersion"] != "before-cost-v1" || snapshot["pricingTime"] == nil || snapshot["costPeriod"] == nil {
		t.Fatalf("billing evidence incomplete: unit=%v copiesMatch=%t snapshot=%v", unit, copiesMatch, snapshot)
	}
	cfg.DefaultMultiplier, cfg.ModelOverrides = 2, nil
	cfg, err = env.store.SaveVideoPricingSettings(env.ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE supplier_cost_rules SET price_per_sec_peak=0.05,price_per_sec_offpeak=0.05,version='after-cost-v2'`); err != nil {
		t.Fatal(err)
	}
	stale := input
	stale.ClientRequestID = "stale-video-estimate"
	if _, err := env.store.CreateTaskDirect(env.ctx, user.ID, stale); !errors.Is(err, ErrVideoPriceChanged) {
		t.Fatalf("changed price must reject without charging: %v", err)
	}
	input.ExpectedTotal = nil
	replay, err := env.store.CreateTaskDirect(env.ctx, user.ID, input)
	if err != nil || !replay.AlreadyDone || replay.Task.ID != created.Task.ID || replay.Task.Cost != 0.24 || replay.Balance != 9.66 {
		t.Fatalf("retry must replay original order ahead of current pricing: %+v err=%v", replay, err)
	}
	// A configuration rollback must not bypass a modern client's confirmed
	// total merely because the recalculated price now uses fixed rules.
	cfg.Enabled = false
	if _, err := env.store.SaveVideoPricingSettings(env.ctx, cfg); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE retail_price_rules SET price_per_sec=0.06`); err != nil {
		t.Fatal(err)
	}
	stale.ClientRequestID = "dynamic-to-fixed-price-change"
	if _, err := env.store.CreateTaskDirect(env.ctx, user.ID, stale); !errors.Is(err, ErrVideoPriceChanged) {
		t.Fatalf("dynamic-to-fixed switch charged a different confirmed total: %v", err)
	}
	fixedRequest := stale
	fixedRequest.ClientRequestID = "fixed-explicit-price-change"
	wrongFixedTotal := 0.29
	fixedRequest.ExpectedTotal = &wrongFixedTotal
	if _, err := env.store.CreateTaskDirect(env.ctx, user.ID, fixedRequest); !errors.Is(err, ErrVideoPriceChanged) {
		t.Fatalf("fixed pricing ignored an explicit mismatching total: %v", err)
	}
	var after string
	var tasks, orders, charges int
	if err := env.pool.QueryRow(env.ctx, `SELECT retail_snapshot::text FROM generation_tasks WHERE public_id=$1`, created.Task.ID).Scan(&after); err != nil {
		t.Fatal(err)
	}
	if err := env.pool.QueryRow(env.ctx, `SELECT (SELECT COUNT(*) FROM generation_tasks WHERE user_id=$1),(SELECT COUNT(*) FROM consumption_orders WHERE user_id=$1),(SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1 AND type='task_charge')`, user.ID).Scan(&tasks, &orders, &charges); err != nil {
		t.Fatal(err)
	}
	if frozen != after || tasks != 2 || orders != 2 || charges != 2 {
		t.Fatalf("price updates/retries changed historical billing: frozen=%t tasks=%d orders=%d charges=%d", frozen == after, tasks, orders, charges)
	}
	for _, id := range []string{legacy.Task.ID, created.Task.ID} {
		if err := env.store.FailTaskUpstream(env.ctx, taskInternalID(t, env, id), "isolated test refund"); err != nil {
			t.Fatal(err)
		}
		if err := env.store.FailTaskUpstream(env.ctx, taskInternalID(t, env, id), "duplicate isolated test refund"); err != nil {
			t.Fatal(err)
		}
	}
	if balance, err := env.store.GetBalance(env.ctx, user.ID); err != nil || balance != 10 {
		t.Fatalf("old and new orders must refund original charged amounts once: balance=%v err=%v", balance, err)
	}
}

func TestVideoPricingPinnedClockPeakOffpeakAndSeedPreservationIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	textMode, _, _, modelID := testCatalogIDs(t, env)
	if _, err := env.pool.Exec(env.ctx, `UPDATE supplier_cost_rules SET price_per_sec_peak=0.04,price_per_sec_offpeak=0.03`); err != nil {
		t.Fatal(err)
	}
	cfg := DefaultVideoPricingSettings()
	cfg.Enabled = true
	for _, tc := range []struct {
		at, period string
		cost, unit float64
	}{
		{"2026-11-13T07:59:59+08:00", "offpeak", 0.03, 0.036},
		{"2026-11-13T08:00:00+08:00", "peak", 0.04, 0.048},
		{"2026-11-14T00:00:00+08:00", "offpeak", 0.03, 0.036},
	} {
		at, err := time.Parse(time.RFC3339, tc.at)
		if err != nil {
			t.Fatal(err)
		}
		scoped := *env.store
		scoped.videoPricing = &videoPricingContext{Settings: cfg, Time: at}
		request := seededDirectRequest(textMode, modelID)
		request.Resolution = "480P"
		route, err := scoped.ResolveDirectRoute(env.ctx, request)
		if err != nil || route.CostPerSecond != tc.cost || route.CostPeriod != tc.period || !route.PricingTime.Equal(at) || math.Abs(route.Retail.PricePerSecond-tc.unit) > 1e-9 {
			t.Fatalf("candidate costs must share pinned DB time: route=%+v err=%v", route, err)
		}
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE supplier_cost_rules SET price_per_sec_peak=0.0777,price_per_sec_offpeak=0.0666,version='admin-preserved'`); err != nil {
		t.Fatal(err)
	}
	if err := env.store.SeedCreationCatalog(env.ctx); err != nil {
		t.Fatal(err)
	}
	var changed int
	if err := env.pool.QueryRow(env.ctx, `SELECT COUNT(*) FROM supplier_cost_rules WHERE version<>'admin-preserved' OR price_per_sec_peak<>0.0777 OR price_per_sec_offpeak<>0.0666`).Scan(&changed); err != nil || changed != 0 {
		t.Fatalf("startup must not overwrite configured prices: changed=%d err=%v", changed, err)
	}
}
