package worker

import (
	"reflect"
	"testing"
	"time"
)

func TestImageSpoolCleanupScheduleDoesNotFollowEveryClaimTick(t *testing.T) {
	start := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	var next time.Time
	var checks []time.Duration
	// The normal worker claims every four seconds, but cleanup runs only at
	// startup and each minute even when the preceding cleanup failed.
	for elapsed := time.Duration(0); elapsed <= 2*time.Minute; elapsed += 4 * time.Second {
		if imageSpoolCleanupDue(start.Add(elapsed), &next) {
			checks = append(checks, elapsed)
		}
	}
	if !reflect.DeepEqual(checks, []time.Duration{0, time.Minute, 2 * time.Minute}) {
		t.Fatalf("cleanup followed claim cadence: %v", checks)
	}
	// A long generation delays cleanup; it must not produce catch-up scans.
	late := start.Add(5 * time.Minute)
	if !imageSpoolCleanupDue(late, &next) || imageSpoolCleanupDue(late, &next) || imageSpoolCleanupDue(late.Add(4*time.Second), &next) {
		t.Fatal("delayed cleanup repeated before its next minute")
	}
}
