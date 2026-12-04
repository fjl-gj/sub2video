package store

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/db"
)

type workflowSelectionFixture struct {
	env          *integrationStore
	mode, model  string
	cheap, fixed string
	request      DirectRouteRequest
}

func newWorkflowSelectionFixture(t *testing.T) workflowSelectionFixture {
	t.Helper()
	env := openIntegrationStoreWithTimeout(t, 2*time.Minute)
	_, _, mode, model := testCatalogIDs(t, env)
	f := workflowSelectionFixture{env: env, mode: mode, model: model, cheap: "exec_off_h3_multi_zm_u08", fixed: "exec_off_h3_multi_zm_u30"}
	if _, err := env.pool.Exec(env.ctx, `UPDATE supplier_executions SET enabled=(public_id IN ($1,$2))`, f.cheap, f.fixed); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE supplier_executions SET min_duration_sec=2,max_duration_sec=12,
resolutions='["480P","960P"]'::jsonb,aspect_ratios='["9:16"]'::jsonb,min_images=1,max_images=4,
supports_generated_audio=FALSE,parameter_mapping='{"seed":4242}'::jsonb WHERE public_id=$1`, f.fixed); err != nil {
		t.Fatal(err)
	}
	for _, cost := range []struct {
		execution, resolution string
		price                 float64
	}{{f.cheap, "480P", .03}, {f.cheap, "768P", .04}, {f.fixed, "480P", .06}, {f.fixed, "960P", .09}} {
		if _, err := env.store.UpsertSupplierCostRule(env.ctx, SupplierCostRule{ExecutionID: cost.execution,
			Resolution: cost.resolution, PeakPerSecond: cost.price, OffpeakPerSecond: cost.price, Currency: "CNY"}); err != nil {
			t.Fatal(err)
		}
	}
	pricing := DefaultVideoPricingSettings()
	pricing.Enabled = true
	if _, err := env.store.SaveVideoPricingSettings(env.ctx, pricing); err != nil {
		t.Fatal(err)
	}
	if err := env.store.UpsertModeModelPolicy(env.ctx, mode, model, true, 1, "", 5, "480P"); err != nil {
		t.Fatal(err)
	}
	f.request = seededDirectRequest(mode, model)
	f.request.Resolution, f.request.AspectRatio, f.request.ImageCount = "480P", "9:16", 1
	return f
}

func workflowSelectionPolicy(t *testing.T, f workflowSelectionFixture) ModelConfiguration {
	t.Helper()
	items, err := f.env.store.ListModelConfigurations(f.env.ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.ModelID == f.model && item.WorkflowID == f.mode {
			return item
		}
	}
	t.Fatal("seeded model/mode policy was not found")
	return ModelConfiguration{}
}

func saveWorkflowSelection(t *testing.T, f workflowSelectionFixture, preferred *string) ModelConfiguration {
	t.Helper()
	policy := workflowSelectionPolicy(t, f)
	err := f.env.store.UpsertModeModelPolicy(f.env.ctx, f.mode, f.model, policy.Enabled, policy.RecommendationRank,
		policy.DisplayBadge, policy.DefaultDuration, policy.DefaultResolution,
		ModelRoutingSelection{PreferredExecutionID: preferred, ExpectedRevision: policy.Revision})
	if err != nil {
		t.Fatalf("save workflow selection: %v", err)
	}
	return workflowSelectionPolicy(t, f)
}

func workflowSelectionInput(t *testing.T, f workflowSelectionFixture, user *User, key string) DirectTaskInput {
	t.Helper()
	image, err := f.env.store.CreateUpload(f.env.ctx, user.ID, "", "reference.png", "image/png", "isolated-reference-not-sent-to-provider", 16)
	if err != nil {
		t.Fatal(err)
	}
	return DirectTaskInput{DirectRouteRequest: f.request, ClientRequestID: key, Prompt: "<Picture 1> 缓缓转身",
		SourceMeta: SourceMeta{Refs: []SourceRefItem{{Type: "upload", ID: image.ID}}}}
}

type workflowFinancialState struct {
	balance                float64
	tasks, orders, entries int
}

func workflowSelectionFinancialState(t *testing.T, f workflowSelectionFixture, user *User) workflowFinancialState {
	t.Helper()
	var state workflowFinancialState
	err := f.env.pool.QueryRow(f.env.ctx, `SELECT
(SELECT balance::float8 FROM wallets WHERE user_id=$1),
(SELECT COUNT(*) FROM generation_tasks WHERE user_id=$1),
(SELECT COUNT(*) FROM consumption_orders WHERE user_id=$1),
(SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1)`, user.ID).Scan(&state.balance, &state.tasks, &state.orders, &state.entries)
	if err != nil {
		t.Fatal(err)
	}
	return state
}

func TestWorkflowSelectionAutoAndFixedUseTheSelectedExecutionCostIntegration(t *testing.T) {
	f := newWorkflowSelectionFixture(t)
	route, err := f.env.store.ResolveDirectRoute(f.env.ctx, f.request)
	if err != nil || route.Offering.ID != f.cheap || route.CostPerSecond != .03 || route.Total != .18 {
		t.Fatalf("AUTO did not choose the lowest billable cost: route=%+v err=%v", route, err)
	}
	saved := saveWorkflowSelection(t, f, &f.fixed)
	if saved.PreferredExecutionID == nil || *saved.PreferredExecutionID != f.fixed {
		t.Fatalf("fixed selection was not returned by admin readback: %+v", saved)
	}
	route, err = f.env.store.ResolveDirectRoute(f.env.ctx, f.request)
	if err != nil || route.Offering.ID != f.fixed || route.CostPerSecond != .06 || route.Retail.PricePerSecond != .072 || route.Total != .36 {
		t.Fatalf("FIXED silently used cheap supply or the wrong sale price: route=%+v err=%v", route, err)
	}
	automaticModel := f.request
	automaticModel.ModelID = ""
	route, err = f.env.store.ResolveDirectRoute(f.env.ctx, automaticModel)
	if err != nil || route.Model.ID != f.model || route.Offering.ID != f.fixed {
		t.Fatalf("automatic model recommendation bypassed fixed execution: route=%+v err=%v", route, err)
	}
	saveWorkflowSelection(t, f, nil)
	route, err = f.env.store.ResolveDirectRoute(f.env.ctx, f.request)
	if err != nil || route.Offering.ID != f.cheap || route.Total != .18 {
		t.Fatalf("return to AUTO did not restore lowest-cost selection: route=%+v err=%v", route, err)
	}
}

func TestWorkflowSelectionUnavailableFixedExecutionNeverFallsBackOrChargesIntegration(t *testing.T) {
	f := newWorkflowSelectionFixture(t)
	saveWorkflowSelection(t, f, &f.fixed)
	user := newIntegrationUser(t, f.env, 10)
	in := workflowSelectionInput(t, f, user, "fixed-unavailable")
	before := workflowSelectionFinancialState(t, f, user)
	for _, scenario := range []struct{ name, disable, restore string }{
		{"disabled", `UPDATE supplier_executions SET enabled=FALSE WHERE public_id=$1`, `UPDATE supplier_executions SET enabled=TRUE WHERE public_id=$1`},
		{"unhealthy", `UPDATE supplier_executions SET health_status='unavailable' WHERE public_id=$1`, `UPDATE supplier_executions SET health_status='unknown' WHERE public_id=$1`},
		{"exhausted", `UPDATE supplier_executions SET quota_status='exhausted' WHERE public_id=$1`, `UPDATE supplier_executions SET quota_status='unknown' WHERE public_id=$1`},
		{"missing_cost", `UPDATE supplier_cost_rules SET status='disabled' WHERE execution_id=(SELECT id FROM supplier_executions WHERE public_id=$1)`, `UPDATE supplier_cost_rules SET status='active' WHERE execution_id=(SELECT id FROM supplier_executions WHERE public_id=$1)`},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			if _, err := f.env.pool.Exec(f.env.ctx, scenario.disable, f.fixed); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if _, err := f.env.pool.Exec(f.env.ctx, scenario.restore, f.fixed); err != nil {
					t.Errorf("restore isolated supply: %v", err)
				}
			})
			if _, err := f.env.store.ResolveDirectRoute(f.env.ctx, f.request); err == nil {
				t.Fatal("unavailable FIXED workflow fell back to the healthy cheaper workflow")
			}
			catalog, err := f.env.store.ListClientCreationCatalog(f.env.ctx)
			if err != nil || len(catalog.Models) != 0 {
				t.Fatalf("unavailable fixed workflow remained selectable: catalog=%+v err=%v", catalog, err)
			}
			if _, err := f.env.store.ResolveCreationOptions(f.env.ctx, f.mode, f.model); err == nil {
				t.Fatal("unavailable fixed workflow inherited another workflow's options")
			}
			attempt := in
			attempt.ClientRequestID += "-" + scenario.name
			if _, err := f.env.store.CreateTaskDirect(f.env.ctx, user.ID, attempt); err == nil {
				t.Fatal("unavailable fixed workflow created a charged task")
			}
			if after := workflowSelectionFinancialState(t, f, user); after != before {
				t.Fatalf("rejected fixed workflow changed billing: before=%+v after=%+v", before, after)
			}
		})
	}
	for _, scenario := range []struct {
		name string
		edit func(*DirectTaskInput)
	}{
		{"other_resolution", func(in *DirectTaskInput) { in.Resolution = "768P" }},
		{"other_aspect", func(in *DirectTaskInput) { in.AspectRatio = "1:1" }},
		{"other_audio", func(in *DirectTaskInput) { in.GenerateAudio = true }},
		{"too_many_images", func(in *DirectTaskInput) { in.SourceMeta.Refs = slices.Repeat(in.SourceMeta.Refs, 5) }},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			attempt := in
			attempt.ClientRequestID += "-" + scenario.name
			scenario.edit(&attempt)
			if _, err := f.env.store.CreateTaskDirect(f.env.ctx, user.ID, attempt); err == nil {
				t.Fatal("unsupported fixed parameter was served by another workflow")
			}
			if after := workflowSelectionFinancialState(t, f, user); after != before {
				t.Fatalf("incompatible fixed parameters changed billing: before=%+v after=%+v", before, after)
			}
		})
	}
}

func TestWorkflowSelectionCatalogOptionsOnlyExposeFixedCapabilitiesIntegration(t *testing.T) {
	f := newWorkflowSelectionFixture(t)
	auto, err := f.env.store.ResolveCreationOptions(f.env.ctx, f.mode, f.model)
	if err != nil || !slices.Contains(auto.Resolutions, "768P") || !auto.SupportsGeneratedAudio || auto.MaxImages != 9 {
		t.Fatalf("AUTO fixture did not combine available capabilities: options=%+v err=%v", auto, err)
	}
	saveWorkflowSelection(t, f, &f.fixed)
	fixed, err := f.env.store.ResolveCreationOptions(f.env.ctx, f.mode, f.model)
	if err != nil || slices.Contains(fixed.Resolutions, "768P") || !slices.Contains(fixed.Resolutions, "960P") ||
		!reflect.DeepEqual(fixed.AspectRatios, []string{"9:16"}) || fixed.SupportsGeneratedAudio || fixed.MaxReferenceAudios != 0 ||
		fixed.MinImages != 1 || fixed.MaxImages != 4 || slices.Contains(fixed.Durations, 1) || slices.Contains(fixed.Durations, 15) {
		t.Fatalf("FIXED options mixed another workflow's capabilities: options=%+v err=%v", fixed, err)
	}
	request := f.request
	request.Resolution = "960P"
	route, err := f.env.store.ResolveDirectRoute(f.env.ctx, request)
	if err != nil || route.Offering.ID != f.fixed || route.Total != .54 {
		t.Fatalf("fixed-only priced option did not route at its own cost: route=%+v err=%v", route, err)
	}
}

func TestWorkflowSelectionRevisionOwnershipAndOmittedFieldContractIntegration(t *testing.T) {
	f := newWorkflowSelectionFixture(t)
	initial := workflowSelectionPolicy(t, f)
	saved := saveWorkflowSelection(t, f, &f.fixed)
	err := f.env.store.UpsertModeModelPolicy(f.env.ctx, f.mode, f.model, true, 1, "", 5, "480P",
		ModelRoutingSelection{ExpectedRevision: initial.Revision})
	if !errors.Is(err, ErrModelRoutingConflict) {
		t.Fatalf("stale selection overwrote a newer administrator choice: %v", err)
	}
	if current := workflowSelectionPolicy(t, f); current.Revision != saved.Revision || current.PreferredExecutionID == nil || *current.PreferredExecutionID != f.fixed {
		t.Fatalf("conflict changed policy: %+v", current)
	}
	if err := f.env.store.UpsertModeModelPolicy(f.env.ctx, f.mode, f.model, true, 7, "保留固定选择", 5, "480P"); err != nil {
		t.Fatalf("existing policy update without routing field failed: %v", err)
	}
	preserved := workflowSelectionPolicy(t, f)
	if preserved.PreferredExecutionID == nil || *preserved.PreferredExecutionID != f.fixed || preserved.RecommendationRank != 7 || preserved.DisplayBadge != "保留固定选择" {
		t.Fatalf("omitted routing field cleared the fixed selection: %+v", preserved)
	}
	textMode, _, _, _ := testCatalogIDs(t, f.env)
	foreignMode := f
	foreignMode.mode = textMode
	foreignPolicy := workflowSelectionPolicy(t, foreignMode)
	for _, choice := range []struct {
		mode, execution string
		revision        int64
	}{
		{f.mode, "missing_execution", preserved.Revision},
		{textMode, f.fixed, foreignPolicy.Revision},
	} {
		selection := choice.execution
		if err := f.env.store.UpsertModeModelPolicy(f.env.ctx, choice.mode, f.model, true, 1, "", 5, "480P",
			ModelRoutingSelection{PreferredExecutionID: &selection, ExpectedRevision: choice.revision}); err == nil {
			t.Fatal("missing or differently-owned execution was accepted")
		}
	}
	if _, err := f.env.pool.Exec(f.env.ctx, `UPDATE supplier_executions SET adapter_code='unverified_adapter' WHERE public_id=$1`, f.fixed); err != nil {
		t.Fatal(err)
	}
	if err := f.env.store.UpsertModeModelPolicy(f.env.ctx, f.mode, f.model, true, 1, "", 5, "480P",
		ModelRoutingSelection{PreferredExecutionID: &f.fixed, ExpectedRevision: preserved.Revision}); err == nil {
		t.Fatal("execution unsupported by the deployed worker was selected")
	}
}

func TestWorkflowSelectionKeepsAcceptedBillingAndExecutionSnapshotsImmutableIntegration(t *testing.T) {
	f := newWorkflowSelectionFixture(t)
	saveWorkflowSelection(t, f, &f.fixed)
	user := newIntegrationUser(t, f.env, 10)
	in := workflowSelectionInput(t, f, user, "fixed-snapshot")
	expected := .36
	in.ExpectedTotal = &expected
	created, err := f.env.store.CreateTaskDirect(f.env.ctx, user.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	var beforeTask, beforeOrder []byte
	if err := f.env.pool.QueryRow(f.env.ctx, `SELECT jsonb_build_array(execution_snapshot,cost_snapshot,retail_snapshot) FROM generation_tasks WHERE public_id=$1`, created.Task.ID).Scan(&beforeTask); err != nil {
		t.Fatal(err)
	}
	if err := f.env.pool.QueryRow(f.env.ctx, `SELECT jsonb_build_array(execution_snapshot,cost_snapshot,retail_snapshot) FROM consumption_orders WHERE public_id=$1`, created.OrderID).Scan(&beforeOrder); err != nil {
		t.Fatal(err)
	}
	var snapshots []map[string]any
	if err := json.Unmarshal(beforeTask, &snapshots); err != nil || len(snapshots) != 3 || snapshots[0]["offeringId"] != f.fixed || snapshots[0]["workflowCode"] != "minimax_h3_zm_u30" || snapshots[1]["costPerSecond"] != .06 || snapshots[2]["total"] != .36 {
		t.Fatalf("accepted task did not freeze selected workflow pricing: snapshots=%s err=%v", beforeTask, err)
	}
	charged := workflowSelectionFinancialState(t, f, user)
	saveWorkflowSelection(t, f, nil)
	if _, err := f.env.pool.Exec(f.env.ctx, `UPDATE supplier_executions SET enabled=FALSE,parameter_mapping='{"seed":999}'::jsonb WHERE public_id=$1`, f.fixed); err != nil {
		t.Fatal(err)
	}
	if _, err := f.env.pool.Exec(f.env.ctx, `UPDATE supplier_cost_rules SET price_per_sec_peak=.99,price_per_sec_offpeak=.99 WHERE execution_id=(SELECT id FROM supplier_executions WHERE public_id=$1)`, f.fixed); err != nil {
		t.Fatal(err)
	}
	in.Prompt = "<Audio 7> 历史幂等请求不能重算"
	replayed, err := f.env.store.CreateTaskDirect(f.env.ctx, user.ID, in)
	if err != nil || !replayed.AlreadyDone || replayed.Task.ID != created.Task.ID || replayed.OrderID != created.OrderID || workflowSelectionFinancialState(t, f, user) != charged {
		t.Fatalf("policy changes rerouted or recharged an accepted key: replay=%+v err=%v", replayed, err)
	}
	var afterTask, afterOrder []byte
	if err := f.env.pool.QueryRow(f.env.ctx, `SELECT jsonb_build_array(execution_snapshot,cost_snapshot,retail_snapshot) FROM generation_tasks WHERE public_id=$1`, created.Task.ID).Scan(&afterTask); err != nil {
		t.Fatal(err)
	}
	if err := f.env.pool.QueryRow(f.env.ctx, `SELECT jsonb_build_array(execution_snapshot,cost_snapshot,retail_snapshot) FROM consumption_orders WHERE public_id=$1`, created.OrderID).Scan(&afterOrder); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(beforeTask, afterTask) || !reflect.DeepEqual(beforeOrder, afterOrder) {
		t.Fatal("administrator selection/cost edits changed historical snapshots")
	}
	pending, err := f.env.store.ListPendingProviderTasks(f.env.ctx, 10)
	if err != nil || len(pending) != 1 || pending[0].WorkflowCode != "minimax_h3_zm_u30" || pending[0].ParameterMapping["seed"] != float64(4242) {
		t.Fatalf("worker did not retain accepted execution after policy changed: pending=%+v err=%v", pending, err)
	}
}

func TestWorkflowSelectionPriceChangeRequiresFreshConfirmationBeforeChargingIntegration(t *testing.T) {
	f := newWorkflowSelectionFixture(t)
	user := newIntegrationUser(t, f.env, 10)
	in := workflowSelectionInput(t, f, user, "changed-workflow-price")
	estimate, err := f.env.store.ResolveDirectRoute(f.env.ctx, f.request)
	if err != nil {
		t.Fatal(err)
	}
	oldTotal := estimate.Total
	in.ExpectedTotal = &oldTotal
	before := workflowSelectionFinancialState(t, f, user)
	saveWorkflowSelection(t, f, &f.fixed)
	if _, err := f.env.store.CreateTaskDirect(f.env.ctx, user.ID, in); !errors.Is(err, ErrVideoPriceChanged) {
		t.Fatalf("workflow price changed without requiring a fresh confirmation: %v", err)
	}
	if after := workflowSelectionFinancialState(t, f, user); after != before {
		t.Fatalf("rejected stale confirmation changed billing: before=%+v after=%+v", before, after)
	}
	updated, err := f.env.store.ResolveDirectRoute(f.env.ctx, f.request)
	if err != nil || updated.Total != .36 {
		t.Fatalf("new fixed workflow price was not available for confirmation: route=%+v err=%v", updated, err)
	}
	in.ExpectedTotal = &updated.Total
	created, err := f.env.store.CreateTaskDirect(f.env.ctx, user.ID, in)
	if err != nil || created.Task.Cost != .36 || created.Balance != 9.64 {
		t.Fatalf("fresh confirmed price did not create exactly one order: result=%+v err=%v", created, err)
	}
}

func TestWorkflowSelectionChangeWaitsForAcceptedOrderSnapshotIntegration(t *testing.T) {
	f := newWorkflowSelectionFixture(t)
	user := newIntegrationUser(t, f.env, 10)
	in := workflowSelectionInput(t, f, user, "selection-order-lock")
	policy := workflowSelectionPolicy(t, f)
	expected := .18
	in.ExpectedTotal = &expected
	ctx, cancel := context.WithTimeout(f.env.ctx, 10*time.Second)
	defer cancel()
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	defer once.Do(func() { close(release) })
	in.Preflight = func(ctx context.Context, _ *Store, route *ResolvedRoute) error {
		if route.Offering.ID != f.cheap {
			return errors.New("initial transaction did not lock AUTO supply")
		}
		close(entered)
		select {
		case <-release:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	orderDone, policyDone := make(chan error, 1), make(chan error, 1)
	go func() { _, err := f.env.store.CreateTaskDirect(ctx, user.ID, in); orderDone <- err }()
	select {
	case <-entered:
	case err := <-orderDone:
		t.Fatalf("order failed before snapshot boundary: %v", err)
	case <-ctx.Done():
		t.Fatal("order did not reach snapshot boundary")
	}
	go func() {
		policyDone <- f.env.store.UpsertModeModelPolicy(ctx, f.mode, f.model, true, policy.RecommendationRank,
			policy.DisplayBadge, policy.DefaultDuration, policy.DefaultResolution,
			ModelRoutingSelection{PreferredExecutionID: &f.fixed, ExpectedRevision: policy.Revision})
	}()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		var waiting int
		if err := f.env.pool.QueryRow(ctx, `SELECT COUNT(*) FROM pg_locks WHERE locktype='advisory' AND mode='ExclusiveLock' AND NOT granted AND objid=hashtext('sub2video:video-pricing')::oid`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting > 0 {
			break
		}
		select {
		case err := <-policyDone:
			t.Fatalf("selection changed before accepted billing committed: %v", err)
		case <-ctx.Done():
			t.Fatal("selection update did not wait for the accepted order snapshot")
		case <-ticker.C:
		}
	}
	once.Do(func() { close(release) })
	for _, done := range []<-chan error{orderDone, policyDone} {
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal("accepted transaction or policy update did not finish")
		}
	}
	var selected string
	var charged float64
	if err := f.env.pool.QueryRow(f.env.ctx, `SELECT execution_snapshot->>'offeringId',cost::float8 FROM generation_tasks WHERE user_id=$1 AND client_request_id=$2`, user.ID, in.ClientRequestID).Scan(&selected, &charged); err != nil {
		t.Fatal(err)
	}
	if selected != f.cheap || charged != .18 {
		t.Fatalf("order mixed old routing and new policy: execution=%s charged=%v", selected, charged)
	}
	updated, err := f.env.store.ResolveDirectRoute(f.env.ctx, f.request)
	if err != nil || updated.Offering.ID != f.fixed || updated.Total != .36 {
		t.Fatalf("next request did not observe the committed fixed choice: route=%+v err=%v", updated, err)
	}
}

func TestWorkflowSelectionMigrationPreservesExistingPoliciesAsAutoIntegration(t *testing.T) {
	f := newWorkflowSelectionFixture(t)
	var before []byte
	const legacyRows = `SELECT jsonb_agg(to_jsonb(policy)-'preferred_execution_id'-'revision' ORDER BY policy.id) FROM mode_model_policies policy`
	if err := f.env.pool.QueryRow(f.env.ctx, legacyRows).Scan(&before); err != nil {
		t.Fatal(err)
	}
	// Reconstruct the prior table shape only inside this test-owned schema,
	// then apply the actual embedded migration to populated existing policies.
	if _, err := f.env.pool.Exec(f.env.ctx, `ALTER TABLE mode_model_policies DROP COLUMN preferred_execution_id,DROP COLUMN revision;
DELETE FROM schema_migrations WHERE version='025_model_execution_selection'`); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(f.env.ctx, f.env.pool); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(f.env.ctx, f.env.pool); err != nil {
		t.Fatalf("selection migration was not idempotent: %v", err)
	}
	var after []byte
	if err := f.env.pool.QueryRow(f.env.ctx, legacyRows).Scan(&after); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(before, after) {
		t.Fatal("selection migration changed existing model-policy values")
	}
	var policies, automatic int
	if err := f.env.pool.QueryRow(f.env.ctx, `SELECT COUNT(*),COUNT(*) FILTER (WHERE preferred_execution_id IS NULL AND revision=1) FROM mode_model_policies`).Scan(&policies, &automatic); err != nil || policies == 0 || automatic != policies {
		t.Fatalf("existing policies did not preserve automatic selection: total=%d auto=%d err=%v", policies, automatic, err)
	}
	route, err := f.env.store.ResolveDirectRoute(f.env.ctx, f.request)
	if err != nil || route.Offering.ID != f.cheap || route.Total != .18 {
		t.Fatalf("migrated existing policy stopped automatic routing: route=%+v err=%v", route, err)
	}
}

func TestWorkflowSelectionAdminRejectsInvalidU30CapabilitiesIntegration(t *testing.T) {
	f := newWorkflowSelectionFixture(t)
	in := supplierOfferingFixture(t, f.env)
	in.ModeID, in.WorkflowCode, in.UpstreamWorkflowID = f.mode, "minimax_h3_zm_u30", "minimax_h3_zm_u30"
	in.Enabled, in.SupportsGeneratedAudio = false, true
	in.MinImages, in.MaxImages = 1, 9
	in.Resolutions, in.AspectRatios = []string{"480P", "960P"}, []string{"9:16"}
	before := offeringTableCounts(t, f.env)
	invalid := in
	invalid.AspectRatios = []string{"1:1"}
	if _, err := f.env.store.CreateSupplierOffering(f.env.ctx, invalid); err == nil {
		t.Fatal("administrator created U30 with unsupported square aspect")
	}
	if after := offeringTableCounts(t, f.env); after != before {
		t.Fatalf("rejected creation partially persisted: before=%v after=%v", before, after)
	}
	created, err := f.env.store.CreateSupplierOffering(f.env.ctx, in)
	if err != nil || created.Enabled {
		t.Fatalf("disabled workflow without costs must remain saveable: created=%+v err=%v", created, err)
	}
	if _, err := f.env.store.UpdateSupplierOffering(f.env.ctx, created.ID, invalid); err == nil {
		t.Fatal("administrator changed existing U30 to unsupported square aspect")
	}
	retained, err := f.env.store.GetSupplierOfferingExecution(f.env.ctx, created.ID)
	if err != nil || !reflect.DeepEqual(retained.AspectRatios, []string{"9:16"}) || retained.Enabled {
		t.Fatalf("invalid update changed the saved execution: retained=%+v err=%v", retained, err)
	}
}
