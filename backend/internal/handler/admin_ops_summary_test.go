package handler

import (
	"testing"

	"github.com/sbu2video/backend/internal/store"
)

func TestOpsNeedsAttention(t *testing.T) {
	healthyDeps := opsDependencyStatus{
		DatabaseOK:        true,
		RedisStatus:       "ok",
		ObjectStorageOK:   true,
		ObjectStorageType: "minio",
	}
	if opsNeedsAttention(store.OpsSummary{ActiveTasks: 3, EnabledSuppliers: 1}, healthyDeps) {
		t.Fatal("healthy system with active tasks should not trigger attention")
	}

	cases := []struct {
		name    string
		summary store.OpsSummary
		deps    opsDependencyStatus
	}{
		{
			name:    "review required task",
			summary: store.OpsSummary{ReviewRequiredTasks: 1},
			deps:    healthyDeps,
		},
		{
			name:    "waiting delivery task",
			summary: store.OpsSummary{WaitingDeliveryTasks: 1},
			deps:    healthyDeps,
		},
		{
			name:    "waiting config task",
			summary: store.OpsSummary{WaitingConfigTasks: 1},
			deps:    healthyDeps,
		},
		{
			name:    "unhealthy supplier execution",
			summary: store.OpsSummary{UnhealthyExecutions: 1},
			deps:    healthyDeps,
		},
		{
			name:    "database unreachable",
			summary: store.OpsSummary{},
			deps:    opsDependencyStatus{DatabaseOK: false, RedisStatus: "ok"},
		},
		{
			name:    "redis down",
			summary: store.OpsSummary{},
			deps:    opsDependencyStatus{DatabaseOK: true, RedisStatus: "down"},
		},
	}

	for _, tc := range cases {
		if !opsNeedsAttention(tc.summary, tc.deps) {
			t.Fatalf("case %q: expected attentionRequired=true", tc.name)
		}
	}
}
