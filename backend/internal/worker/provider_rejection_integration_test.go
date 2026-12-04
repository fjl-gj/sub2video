package worker

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/store"
)

func TestWorkerConfirmedParameterRejectionRefundsWithoutDisablingSupplyIntegration(t *testing.T) {
	ctx, st := openWorkerIntegrationStore(t)
	var submits, polls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			polls.Add(1)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		submits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":"RequestParameterIsWrong","msg":"参数 prompt 中引用了 <Audio 7>，但本工作流最多支持 3 个音频，请删除提示词中多余的音频引用后重试。","data":null}`))
	}))
	defer provider.Close()
	if _, err := st.Pool.Exec(ctx, `UPDATE suppliers SET token_encrypted='',base_url=$1 WHERE code='autodl'`, provider.URL); err != nil {
		t.Fatal(err)
	}
	readHealth := func() string {
		t.Helper()
		var value string
		if err := st.Pool.QueryRow(ctx, `SELECT jsonb_build_object(
 'executions',(SELECT jsonb_agg(jsonb_build_array(public_id,failure_count,health_status,enabled) ORDER BY public_id) FROM supplier_executions),
 'offerings',(SELECT jsonb_agg(jsonb_build_array(public_id,failure_count,health_status,enabled) ORDER BY public_id) FROM supplier_offerings))::text`).Scan(&value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	beforeHealth := readHealth()
	runner := &Runner{Store: st, Cfg: config.Config{AutoDLToken: "isolated-fake-provider", AutoDLBaseURL: provider.URL}}
	// Three user validation mistakes must not trip the supplier's three-failure cutoff.
	for i := 0; i < 3; i++ {
		t.Run(fmt.Sprintf("rejected_input_%d", i+1), func(t *testing.T) {
			user, err := st.CreateUserWithWallet(ctx, fmt.Sprintf("rejected-%d@example.test", i), "unused", "worker", "worker", 100)
			if err != nil {
				t.Fatal(err)
			}
			out, err := st.CreateTaskDirect(ctx, user.ID, store.DirectTaskInput{DirectRouteRequest: store.DirectRouteRequest{ModeID: "mode_text_to_video", ModelID: "mdl_h3", DurationSeconds: 5, Resolution: "768P", AspectRatio: "16:9", SupplierTokenFallback: "isolated-fake-provider"}, ClientRequestID: "parameter-" + store.NewPublicID(), Prompt: "参数拒绝测试镜头", Title: "参数拒绝"})
			if err != nil {
				t.Fatal(err)
			}
			// Reconstruct an already queued pre-validation task. New requests
			// reject this prompt before charging, while historical tasks still
			// require the provider rejection/refund path under test here.
			if _, err := st.Pool.Exec(ctx, `UPDATE generation_tasks SET prompt=$2,input_snapshot=jsonb_set(input_snapshot,'{prompt}',to_jsonb($2::text)) WHERE public_id=$1`, out.Task.ID, "参考 <Audio 7> 的声音"); err != nil {
				t.Fatal(err)
			}
			for tick := 0; tick < 2; tick++ {
				if err := runner.Tick(ctx); err != nil {
					t.Fatal(err)
				}
			}
			var status, upstream, orderStatus string
			var uncertain bool
			var balance, charge, refunded float64
			var refunds, unknownEvents, failedEvents int
			err = st.Pool.QueryRow(ctx, `SELECT task.status,task.upstream_status,task.submit_uncertain,orders.status,wallet.balance::float8,task.cost::float8,
 (SELECT COUNT(*) FROM wallet_ledger WHERE ref_type='task' AND ref_id=task.public_id AND type='task_refund'),
 (SELECT COALESCE(SUM(amount),0)::float8 FROM wallet_ledger WHERE ref_type='task' AND ref_id=task.public_id AND type='task_refund'),
 (SELECT COUNT(*) FROM provider_task_events WHERE task_id=task.id AND event_type='submit_unknown'),
 (SELECT COUNT(*) FROM provider_task_events WHERE task_id=task.id AND event_type='failed')
 FROM generation_tasks task JOIN wallets wallet ON wallet.user_id=task.user_id JOIN consumption_orders orders ON orders.task_id=task.id WHERE task.public_id=$1`, out.Task.ID).
				Scan(&status, &upstream, &uncertain, &orderStatus, &balance, &charge, &refunds, &refunded, &unknownEvents, &failedEvents)
			if err != nil {
				t.Fatal(err)
			}
			if status != "failed" || upstream != "FAILED" || uncertain || orderStatus != "refunded" || balance != 100 || charge <= 0 || refunds != 1 || refunded != charge || unknownEvents != 0 || failedEvents != 1 {
				t.Fatalf("wrong rejection transition: status=%s upstream=%s unknown=%v order=%s balance=%v charge=%v refunds=%d refunded=%v unknownEvents=%d failedEvents=%d", status, upstream, uncertain, orderStatus, balance, charge, refunds, refunded, unknownEvents, failedEvents)
			}
			if submits.Load() != int32(i+1) || polls.Load() != 0 {
				t.Fatalf("rejected request retried or polled: submits=%d polls=%d", submits.Load(), polls.Load())
			}
			if after := readHealth(); after != beforeHealth {
				t.Fatalf("parameter rejection changed supplier health: before=%s after=%s", beforeHealth, after)
			}
		})
	}
}
