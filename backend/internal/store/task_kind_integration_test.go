package store

import (
	"errors"
	"fmt"
	"testing"
)

func TestTaskKindFiltersShareKeywordStatusCountsAndPaginationIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	owner, err := env.store.CreateUserWithWallet(env.ctx, "kind-owner@example.test", "unused", "Owner", "Owner", 10)
	if err != nil {
		t.Fatal(err)
	}
	other, err := env.store.CreateUserWithWallet(env.ctx, "kind-other@example.test", "unused", "Other", "Other", 10)
	if err != nil {
		t.Fatal(err)
	}
	insert := func(userID int64, kind, status, title string) {
		t.Helper()
		if _, err := env.pool.Exec(env.ctx, `INSERT INTO generation_tasks(public_id,user_id,title,workflow,status,duration_sec,resolution,cost,task_kind) VALUES($1,$2,$3,'fixture',$4,0,'fixture',0,$5)`, NewTaskID(), userID, title, status, kind); err != nil {
			t.Fatal(err)
		}
	}
	for _, status := range []string{"queued", "running", "completed", "failed"} {
		insert(owner.ID, "image", status, "kind-filter image "+status)
	}
	for i, status := range []string{"queued", "queued", "completed", "failed"} {
		insert(owner.ID, "video", status, fmt.Sprintf("kind-filter video %d", i))
	}
	insert(owner.ID, "image", "queued", "outside-keyword")
	insert(other.ID, "image", "completed", "kind-filter foreign image")
	for _, tc := range []struct {
		kind                                      string
		total, queued, running, completed, failed int
	}{{"", 8, 3, 1, 2, 2}, {"image", 4, 1, 1, 1, 1}, {"video", 4, 2, 0, 1, 1}} {
		items, total, counts, err := env.store.ListTasksMatching(env.ctx, owner.ID, "全部", 1, 2, "kind-filter", tc.kind, "")
		if err != nil {
			t.Fatal(err)
		}
		if total != tc.total || len(items) != 2 || counts["全部"] != tc.total || counts["排队中"] != tc.queued || counts["生成中"] != tc.running || counts["已完成"] != tc.completed || counts["失败"] != tc.failed {
			t.Fatalf("kind=%q list/count mismatch: total=%d counts=%v", tc.kind, total, counts)
		}
		for _, item := range items {
			if tc.kind != "" && item.Kind != tc.kind {
				t.Fatalf("wrong kind on page: %q", item.Kind)
			}
		}
		second, secondTotal, secondCounts, err := env.store.ListTasksMatching(env.ctx, owner.ID, "全部", 2, 2, "kind-filter", tc.kind, "")
		if err != nil || secondTotal != total || len(second) != 2 || second[0].ID == items[0].ID || secondCounts["全部"] != counts["全部"] {
			t.Fatalf("kind=%q pagination drift: %v", tc.kind, err)
		}
		filtered, statusTotal, statusCounts, err := env.store.ListTasksMatching(env.ctx, owner.ID, "已完成", 1, 20, "kind-filter", tc.kind, "")
		if err != nil || statusTotal != tc.completed || len(filtered) != tc.completed || statusCounts["全部"] != tc.total || statusCounts["失败"] != tc.failed {
			t.Fatalf("kind=%q current status narrowed the counters: total=%d counts=%v err=%v", tc.kind, statusTotal, statusCounts, err)
		}
	}
	admin, total, counts, err := env.store.ListAdminTasks(env.ctx, "已完成", "kind-filter", 1, 1, "image")
	if err != nil || total != 2 || len(admin) != 1 || admin[0].Kind != "image" || counts["全部"] != 5 || counts["已完成"] != 2 || counts["排队中"] != 1 {
		t.Fatalf("admin image counters not scoped to kind and keyword: total=%d counts=%v err=%v", total, counts, err)
	}
	admin, total, counts, err = env.store.ListAdminTasks(env.ctx, "全部", "kind-filter", 2, 2, "video")
	if err != nil || total != 4 || len(admin) != 2 || counts["全部"] != 4 || counts["排队中"] != 2 || counts["生成中"] != 0 {
		t.Fatalf("admin video pagination incorrect: total=%d counts=%v err=%v", total, counts, err)
	}
	for _, item := range admin {
		if item.Kind != "video" {
			t.Fatal("admin video page contains image")
		}
	}
	_, total, counts, err = env.store.ListAdminTasks(env.ctx, "全部", "kind-filter", 1, 20, "")
	if err != nil || total != 9 || counts["全部"] != 9 {
		t.Fatal("unfiltered admin contract changed", err)
	}
	for _, invalid := range []string{"all", "Image", "audio", "image,video", " video "} {
		if _, _, _, err := env.store.ListTasksMatching(env.ctx, owner.ID, "", 1, 20, "", invalid, ""); !errors.Is(err, ErrInvalidTaskKind) {
			t.Fatalf("client accepted invalid kind=%q: %v", invalid, err)
		}
		if _, _, _, err := env.store.ListAdminTasks(env.ctx, "", "", 1, 20, invalid); !errors.Is(err, ErrInvalidTaskKind) {
			t.Fatalf("admin accepted invalid kind=%q: %v", invalid, err)
		}
	}
}
