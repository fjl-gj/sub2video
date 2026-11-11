package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
)

func TestTaskKindHTTPFiltersCountsAndRejectsInvalidKindsIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx := context.Background()
	owner, err := st.CreateUserWithWallet(ctx, "kind-http@example.test", "unused", "Owner", "Owner", 10)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = st.Pool.Exec(ctx, `UPDATE users SET role='admin' WHERE id=$1`, owner.ID); err != nil {
		t.Fatal(err)
	}
	owner.Role = "admin"
	for _, item := range []struct{ kind, status string }{{"image", "queued"}, {"image", "completed"}, {"video", "completed"}, {"video", "failed"}} {
		if _, err = st.Pool.Exec(ctx, `INSERT INTO generation_tasks(public_id,user_id,title,workflow,status,duration_sec,resolution,cost,task_kind) VALUES($1,$2,'kind fixture','fixture',$3,0,'fixture',0,$4)`, store.NewTaskID(), owner.ID, item.status, item.kind); err != nil {
			t.Fatal(err)
		}
	}
	cfg := config.Config{JWTSecret: "kind-http-fixture-jwt", CORSOrigin: "*"}
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	token := deliveryTestToken(t, owner, cfg.JWTSecret)
	get := func(path string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}
	for _, base := range []string{"/api/v1/client/tasks", "/api/v1/admin/tasks"} {
		for _, tc := range []struct {
			query, kind                           string
			total, all, queued, completed, failed int
		}{{"", "", 4, 4, 1, 2, 1}, {"?kind=image", "image", 2, 2, 1, 1, 0}, {"?kind=video", "video", 2, 2, 0, 1, 1}, {"?kind=image&status=completed&page=1&pageSize=1", "image", 1, 2, 1, 1, 0}} {
			res := get(base + tc.query)
			if res.Code != 200 {
				t.Fatalf("%s: status=%d %s", base+tc.query, res.Code, res.Body.String())
			}
			var body struct {
				Items []struct {
					Kind string `json:"kind"`
				} `json:"items"`
				Total  int            `json:"total"`
				Counts map[string]int `json:"counts"`
			}
			if err = json.Unmarshal(res.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.Total != tc.total || body.Counts["全部"] != tc.all || body.Counts["排队中"] != tc.queued || body.Counts["已完成"] != tc.completed || body.Counts["失败"] != tc.failed {
				t.Fatalf("%s filter/count mismatch: %+v", base+tc.query, body)
			}
			for _, item := range body.Items {
				if tc.kind != "" && item.Kind != tc.kind {
					t.Fatalf("%s included kind=%q", base+tc.query, item.Kind)
				}
			}
		}
		for _, kind := range []string{"all", "audio", "Image", "image%2Cvideo"} {
			res := get(base + "?kind=" + kind)
			if res.Code != 400 || !strings.Contains(res.Body.String(), `"code":"INVALID_TASK_KIND"`) {
				t.Fatalf("%s accepted invalid kind=%q status=%d", base, kind, res.Code)
			}
		}
	}
}
