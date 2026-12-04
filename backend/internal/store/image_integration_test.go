package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
)

func imageFixture(t *testing.T, env *integrationStore) (*User, string, ImageSettings) {
	t.Helper()
	u, err := env.store.CreateUserWithWallet(env.ctx, "image@example.test", "unused-image-test", "Image", "Image", 10)
	if err != nil {
		t.Fatal(err)
	}
	p, err := env.store.ResolveCurrentProjectID(env.ctx, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	cfg := DefaultImageSettings()
	cfg.Enabled = true
	cfg.BaseURL = "https://images.example.test/v1"
	cfg.APIKey = "fixture-not-production"
	cfg.Models[0].Enabled = true
	cfg.Models[0].Prices = []ImagePrice{{Size: "1024x1024", Quality: "low", PricePerImage: 0.25}}
	cfg, err = env.store.SaveImageSettings(env.ctx, "image-integration-secret", cfg)
	if err != nil {
		t.Fatal(err)
	}
	return u, p, cfg
}
func imageInput(project string, revision int64, key string) ImageTaskInput {
	return ImageTaskInput{ImageParams: ImageParams{ModelID: "gpt-image-2", Size: "1024x1024", Quality: "low", Count: 1}, Prompt: "A deterministic image fixture", ProjectID: project, ClientRequestID: key, PricingRevision: fmt.Sprint(revision)}
}
func TestImageTaskAtomicIdempotencyPricingAndVideoIsolationIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	u, project, cfg := imageFixture(t, env)
	in := imageInput(project, cfg.Revision, "image-request-fixture-0001")
	var wg sync.WaitGroup
	ids := make(chan string, 8)
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			result, err := env.store.CreateImageTask(env.ctx, u.ID, in)
			if err != nil {
				errs <- err
				return
			}
			ids <- result.Task.ID
		}()
	}
	wg.Wait()
	close(ids)
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	taskID := ""
	for id := range ids {
		if taskID != "" && id != taskID {
			t.Fatal("duplicate image task")
		}
		taskID = id
	}
	var tasks, orders, ledger int
	var balance float64
	if err := env.pool.QueryRow(env.ctx, `SELECT (SELECT COUNT(*) FROM generation_tasks),(SELECT COUNT(*) FROM consumption_orders),(SELECT COUNT(*) FROM wallet_ledger WHERE type='task_charge'),(SELECT balance::float8 FROM wallets WHERE user_id=$1)`, u.ID).Scan(&tasks, &orders, &ledger, &balance); err != nil {
		t.Fatal(err)
	}
	if tasks != 1 || orders != 1 || ledger != 1 || balance != 9.75 {
		t.Fatalf("non-atomic image charge: tasks=%d orders=%d ledger=%d balance=%v", tasks, orders, ledger, balance)
	}
	in.Prompt = "different input"
	if _, err := env.store.CreateImageTask(env.ctx, u.ID, in); !errors.Is(err, ErrImageRequestConflict) {
		t.Fatalf("request body mismatch accepted: %v", err)
	}
	if _, err := env.store.CreateTaskDirect(env.ctx, u.ID, DirectTaskInput{ClientRequestID: in.ClientRequestID}); !errors.Is(err, ErrImageRequestConflict) {
		t.Fatalf("image request ID was accepted as video replay: %v", err)
	}
	queued, err := env.store.ListPendingProviderTasks(env.ctx, 20)
	if err != nil || len(queued) != 0 {
		t.Fatalf("video queue claimed image: %v %v", queued, err)
	}
	items, total, _, err := env.store.ListTasks(env.ctx, u.ID, "全部", 1, 20)
	if err != nil || total != 1 || items[0].Kind != "image" {
		t.Fatal("unified task list lost image kind", err)
	}
	cfg.Models[0].Prices[0].PricePerImage = 0.5
	cfg, err = env.store.SaveImageSettings(env.ctx, "image-integration-secret", cfg)
	if err != nil {
		t.Fatal(err)
	}
	in = imageInput(project, cfg.Revision-1, "image-request-fixture-0002")
	if _, err = env.store.CreateImageTask(env.ctx, u.ID, in); !errors.Is(err, ErrImageConflict) {
		t.Fatalf("stale confirmed price accepted: %v", err)
	}
	balance, _ = env.store.GetBalance(env.ctx, u.ID)
	if balance != 9.75 {
		t.Fatal("stale price charged wallet")
	}
	replay := imageInput(project, cfg.Revision-1, "image-request-fixture-0001")
	replay.Preflight = func(context.Context, *Store) error { return ErrImageUnavailable }
	original, err := env.store.CreateImageTask(env.ctx, u.ID, replay)
	if err != nil || !original.AlreadyDone || original.Task.ID != taskID {
		t.Fatal("price update broke idempotent replay", err)
	}
	cfg.Models[0].Prices[0].PricePerImage = 20
	cfg, err = env.store.SaveImageSettings(env.ctx, "image-integration-secret", cfg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = env.store.CreateImageTask(env.ctx, u.ID, imageInput(project, cfg.Revision, "image-insufficient-fixture-01")); !errors.Is(err, ErrImageInsufficientBalance) {
		t.Fatalf("insufficient image balance was not typed: %v", err)
	}
	if err = env.pool.QueryRow(env.ctx, `SELECT (SELECT COUNT(*) FROM generation_tasks),(SELECT COUNT(*) FROM consumption_orders),(SELECT COUNT(*) FROM wallet_ledger WHERE type='task_charge'),(SELECT balance::float8 FROM wallets WHERE user_id=$1)`, u.ID).Scan(&tasks, &orders, &ledger, &balance); err != nil {
		t.Fatal(err)
	}
	if tasks != 1 || orders != 1 || ledger != 1 || balance != 9.75 {
		t.Fatal("insufficient image balance mutated tasks or accounting")
	}
}
func TestImageSubmissionFenceRefundAndAssetPersistenceIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	u, project, cfg := imageFixture(t, env)
	created, err := env.store.CreateImageTask(env.ctx, u.ID, imageInput(project, cfg.Revision, "image-dispatch-fixture-01"))
	if err != nil {
		t.Fatal(err)
	}
	task, err := env.store.ClaimImageTask(env.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = env.store.ClaimImageTask(env.ctx); !errors.Is(err, ErrNotFound) {
		t.Fatal("two simultaneous image leases")
	}
	if err = env.store.StartImageSubmit(env.ctx, task); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err = env.store.CancelTask(env.ctx, u.ID, task.ID); err == nil {
		t.Fatal("in-flight image cancelled by creator")
	}
	if _, err = env.pool.Exec(env.ctx, `UPDATE users SET role='admin' WHERE id=$1`, u.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err = env.store.AdminCancelTask(env.ctx, u.ID, task.ID); err == nil {
		t.Fatal("in-flight image cancelled by administrator")
	}
	if _, err = env.pool.Exec(env.ctx, `UPDATE generation_tasks SET claim_expires_at=NOW()-INTERVAL '1 second' WHERE public_id=$1`, task.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = env.store.ClaimImageTask(env.ctx); !errors.Is(err, ErrNotFound) {
		t.Fatal("ambiguous image was automatically resubmitted")
	}
	state, err := env.store.GetImageTask(env.ctx, u.ID, task.ID)
	if err != nil || !state.ReviewRequired {
		t.Fatal("uncertainty not retained", err)
	}
	if _, err = env.pool.Exec(env.ctx, `UPDATE users SET role='admin' WHERE id=$1`, u.ID); err != nil {
		t.Fatal(err)
	}
	evidence := TaskReconciliationInput{Action: "refund", Confirmed: true, Evidence: "已在隔离供应商日志中核对，此请求明确未受理。"}
	resume := evidence
	resume.Action = "resume"
	resume.UpstreamTaskID = "fake-upstream-id"
	if _, err = env.store.ReconcileTaskSubmission(env.ctx, u.ID, task.ID, resume); !errors.Is(err, ErrReconciliationInput) {
		t.Fatal("image resume accepted", err)
	}
	out, err := env.store.ReconcileTaskSubmission(env.ctx, u.ID, task.ID, evidence)
	if err != nil || out.Refund != 0.25 {
		t.Fatal("image refund failed", err)
	}
	out, err = env.store.ReconcileTaskSubmission(env.ctx, u.ID, task.ID, evidence)
	if err != nil || !out.AlreadyResolved {
		t.Fatal("image refund replay failed", err)
	}
	balance, _ := env.store.GetBalance(env.ctx, u.ID)
	if balance != 10 {
		t.Fatal("duplicate or missing image refund")
	}
	completed, err := env.store.CreateImageTask(env.ctx, u.ID, imageInput(project, cfg.Revision, "image-save-fixture-0002"))
	if err != nil {
		t.Fatal(err)
	}
	results, _ := json.Marshal([]ImageResult{{ID: completed.Task.ID + "_1", URL: "https://objects.example.test/image.png", MimeType: "image/png", Width: 1536, Height: 1024, SizeBytes: 1024}})
	if _, err = env.pool.Exec(env.ctx, `UPDATE generation_tasks SET status='completed',result_oss_url='https://objects.example.test/image.png',image_results=$2::jsonb WHERE public_id=$1`, completed.Task.ID, string(results)); err != nil {
		t.Fatal(err)
	}
	item, path, err := env.store.SaveTaskToProject(env.ctx, u.ID, completed.Task.ID, project)
	if err != nil {
		t.Fatal(err)
	}
	if item.Type != "image" || item.MimeType != "image/png" || !strings.HasSuffix(item.Name, ".png") || item.Meta != "1536×1024" || strings.Join(path, "/") != "资产/素材" {
		t.Fatalf("image saved as video or incorrect dimensions: %+v %v", item, path)
	}
	again, _, err := env.store.SaveTaskToProject(env.ctx, u.ID, completed.Task.ID, project)
	if err != nil || again.ID != item.ID {
		t.Fatal("asset save is not idempotent", err)
	}
	_ = created
}
func TestImageSettingsSecretAndCanvasOwnershipConflictIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	u, project, cfg := imageFixture(t, env)
	raw, _ := json.Marshal(cfg)
	if strings.Contains(string(raw), "fixture-not-production") || !cfg.APIKeyConfigured {
		t.Fatal("write-only credential exposed or missing")
	}
	cfg.BaseURL = "https://other.example.test/v1"
	if _, err := env.store.SaveImageSettings(env.ctx, "image-integration-secret", cfg); err == nil {
		t.Fatal("old credential was retained for a new endpoint")
	}
	plain, err := env.store.ImageProviderSecret(env.ctx, "image-integration-secret")
	if err != nil || plain != "fixture-not-production" {
		t.Fatal("endpoint rejection changed credential")
	}
	doc := CanvasDocument{Nodes: []CanvasNode{{ID: "text_one", Type: "text", X: 12, Y: 24, Width: 240, Height: 160, Text: "Fixture"}}, Viewport: CanvasViewport{Zoom: 1}, Draft: &CanvasDraft{Prompt: "draft", ModelID: "gpt-image-2", Size: "1024x1024", Quality: "low"}}
	saved, err := env.store.SaveCanvas(env.ctx, u.ID, project, 0, doc)
	if err != nil || saved.Revision != 1 {
		t.Fatal("canvas not saved", err)
	}
	if _, err = env.store.SaveCanvas(env.ctx, u.ID, project, 0, doc); !errors.Is(err, ErrCanvasConflict) {
		t.Fatal("stale canvas overwrote newer data", err)
	}
	loaded, err := env.store.GetCanvas(env.ctx, u.ID, project)
	if err != nil || loaded.Revision != 1 || loaded.Draft.Prompt != "draft" || len(loaded.Nodes) != 1 {
		t.Fatal("canvas did not survive reload", err)
	}
	other, err := env.store.CreateUserWithWallet(env.ctx, "other-image@example.test", "unused", "Other", "Other", 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = env.store.GetCanvas(env.ctx, other.ID, project); !errors.Is(err, ErrNotFound) {
		t.Fatal("cross-owner canvas readable")
	}
	if _, err = env.store.SaveCanvas(env.ctx, other.ID, project, 1, doc); !errors.Is(err, ErrNotFound) {
		t.Fatal("cross-owner canvas writable")
	}
	foreignProject, err := env.store.ResolveCurrentProjectID(env.ctx, other.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = env.store.CreateImageTask(env.ctx, u.ID, imageInput(foreignProject, cfg.Revision, "image-foreign-fixture-01")); !errors.Is(err, ErrNotFound) {
		t.Fatal("image generation accepted another creator's project")
	}
}
