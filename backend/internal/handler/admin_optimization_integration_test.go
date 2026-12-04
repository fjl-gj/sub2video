package handler_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
)

// This is a thin HTTP contract check over real billing transactions. Supplier
// generation is never invoked; detailed state permutations live in store tests.
func TestAdminOptimizationHTTPContractsIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	admin, err := st.CreateUserWithWallet(ctx, "optimization-admin@http.test", "unused", "Admin", "Admin", 0)
	if err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUserWithWallet(ctx, "optimization-owner@http.test", "unused", "Owner", "Owner", 10)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	admin.Role = "admin"
	project, err := st.ResolveCurrentProjectID(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{JWTSecret: "admin-optimization-http-fixture", SecretKey: "admin-optimization-fixture-secret"}
	settings := store.DefaultImageSettings()
	settings.Enabled, settings.BaseURL, settings.APIKey = true, "https://unused-provider.example.test/v1", "fixture-only"
	settings.Models[0].Enabled = true
	settings.Models[0].Prices = []store.ImagePrice{{Size: "1024x1024", Quality: "low", PricePerImage: 0.25}}
	settings, err = st.SaveImageSettings(ctx, cfg.SecretKey, settings)
	if err != nil {
		t.Fatal(err)
	}
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	adminToken, ownerToken := deliveryTestToken(t, admin, cfg.JWTSecret), deliveryTestToken(t, owner, cfg.JWTSecret)
	create := func(key string) string {
		t.Helper()
		out, err := st.CreateImageTask(ctx, owner.ID, store.ImageTaskInput{
			ImageParams: store.ImageParams{ModelID: "gpt-image-2", Size: "1024x1024", Quality: "low", Count: 1},
			Prompt:      "isolated fixture", ProjectID: project, ClientRequestID: key, PricingRevision: fmt.Sprint(settings.Revision),
		})
		if err != nil {
			t.Fatal(err)
		}
		return out.Task.ID
	}
	type facts struct {
		Status, Order  string
		Balance        float64
		Refunds, Audit int
	}
	readFacts := func(id string) facts {
		t.Helper()
		var f facts
		if err := st.Pool.QueryRow(ctx, `SELECT t.status,o.status,w.balance::float8,
(SELECT COUNT(*) FROM wallet_ledger WHERE ref_type='task' AND ref_id=t.public_id AND type='task_refund'),
(SELECT COUNT(*) FROM admin_audit_logs WHERE target_type='task' AND target_id=t.public_id AND action='task.cancel_refund')
FROM generation_tasks t JOIN consumption_orders o ON o.task_id=t.id JOIN wallets w ON w.user_id=t.user_id WHERE t.public_id=$1`, id).Scan(&f.Status, &f.Order, &f.Balance, &f.Refunds, &f.Audit); err != nil {
			t.Fatal(err)
		}
		return f
	}
	cancelPath := func(id string) string { return "/api/v1/admin/tasks/" + id + "/cancel" }
	cancellable := create("http-cancel-idempotent")
	t.Run("ordinary creator cannot cancel through admin API", func(t *testing.T) {
		before := readFacts(cancellable)
		res := managementRequest(t, router, http.MethodPost, cancelPath(cancellable), ownerToken, nil)
		if res.Code != http.StatusForbidden || readFacts(cancellable) != before {
			t.Fatalf("forbidden cancellation changed state: status=%d body=%s", res.Code, res.Body)
		}
	})
	t.Run("admin success and replay have one refund and audit", func(t *testing.T) {
		for range 2 {
			res := managementRequest(t, router, http.MethodPost, cancelPath(cancellable), adminToken, nil)
			var out struct {
				Task   struct{ ID, Status string } `json:"task"`
				Refund float64                     `json:"refund"`
			}
			if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil || res.Code != http.StatusOK || out.Task.ID != cancellable || out.Task.Status != "失败" || out.Refund != 0.25 {
				t.Fatalf("cancel contract: status=%d body=%s err=%v", res.Code, res.Body, err)
			}
		}
		if got := readFacts(cancellable); got != (facts{Status: "failed", Order: "refunded", Balance: 10, Refunds: 1, Audit: 1}) {
			t.Fatalf("duplicate or incomplete cancellation: %+v", got)
		}
	})
	inflight := create("http-cancel-inflight")
	claimed, err := st.ClaimImageTask(ctx)
	if err != nil || claimed.ID != inflight {
		t.Fatalf("in-flight fixture claim: task=%+v err=%v", claimed, err)
	}
	if err := st.StartImageSubmit(ctx, claimed); err != nil {
		t.Fatal(err)
	}
	t.Run("missing is 404 and accepted work is 409", func(t *testing.T) {
		before := readFacts(inflight)
		if res := managementRequest(t, router, http.MethodPost, cancelPath("tsk_missing_http"), adminToken, nil); res.Code != http.StatusNotFound {
			t.Fatalf("missing cancellation: %d %s", res.Code, res.Body)
		}
		if res := managementRequest(t, router, http.MethodPost, cancelPath(inflight), adminToken, nil); res.Code != http.StatusConflict {
			t.Fatalf("accepted cancellation: %d %s", res.Code, res.Body)
		}
		if after := readFacts(inflight); after != before {
			t.Fatalf("rejected cancellation mutated state: before=%+v after=%+v", before, after)
		}
	})
	atomicID := create("http-cancel-audit-atomic")
	t.Run("audit persistence failure returns 500 without partial refund", func(t *testing.T) {
		before := readFacts(atomicID)
		if _, err := st.Pool.Exec(ctx, `CREATE FUNCTION reject_http_cancel_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected cancel audit failure'; END $$;
CREATE TRIGGER reject_http_cancel_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW WHEN (NEW.action='task.cancel_refund') EXECUTE FUNCTION reject_http_cancel_audit()`); err != nil {
			t.Fatal(err)
		}
		res := managementRequest(t, router, http.MethodPost, cancelPath(atomicID), adminToken, nil)
		if res.Code != http.StatusInternalServerError || readFacts(atomicID) != before {
			t.Fatalf("audit rollback contract: status=%d body=%s before=%+v after=%+v", res.Code, res.Body, before, readFacts(atomicID))
		}
		if _, err := st.Pool.Exec(ctx, `DROP TRIGGER reject_http_cancel_audit ON admin_audit_logs`); err != nil {
			t.Fatal(err)
		}
	})
	if err := st.MarkImageDeliveryReview(ctx, claimed, "accepted-http-image", "图片已生成，交付需要管理员核对"); err != nil {
		t.Fatal(err)
	}
	t.Run("list and detail carry explicit reviewRequired booleans", func(t *testing.T) {
		res := managementRequest(t, router, http.MethodGet, "/api/v1/admin/tasks?status="+url.QueryEscape("待核对"), adminToken, nil)
		var listing struct {
			Items []struct {
				ID             string `json:"id"`
				ReviewRequired *bool  `json:"reviewRequired"`
			} `json:"items"`
			Total int `json:"total"`
		}
		if err := json.Unmarshal(res.Body.Bytes(), &listing); err != nil || res.Code != http.StatusOK || listing.Total != 1 || len(listing.Items) != 1 || listing.Items[0].ID != inflight || listing.Items[0].ReviewRequired == nil || !*listing.Items[0].ReviewRequired {
			t.Fatalf("review listing contract: status=%d body=%s err=%v", res.Code, res.Body, err)
		}
		for id, expected := range map[string]bool{inflight: true, cancellable: false, atomicID: false} {
			res := managementRequest(t, router, http.MethodGet, "/api/v1/admin/tasks/"+id, adminToken, nil)
			var detail struct {
				ReviewRequired *bool `json:"reviewRequired"`
			}
			if err := json.Unmarshal(res.Body.Bytes(), &detail); err != nil || res.Code != http.StatusOK || detail.ReviewRequired == nil || *detail.ReviewRequired != expected {
				t.Fatalf("review detail %s: status=%d body=%s err=%v", id, res.Code, res.Body, err)
			}
		}
	})
}
