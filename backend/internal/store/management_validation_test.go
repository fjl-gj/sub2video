package store

import (
	"math"
	"testing"
	"time"
)

func TestFolderPathsRejectAmbiguousOrUnsafeSegments(t *testing.T) {
	for _, path := range [][]string{nil, {""}, {"资产", ".."}, {"资产", "a/b"}, {"资产", "a\\b"}, {"资产", " x"}, {"资产", "line\nbreak"}} {
		if validateFolderPath(path) == nil {
			t.Errorf("accepted invalid path %q", path)
		}
	}
	if err := validateFolderPath([]string{"资产", "人物", "主角参考"}); err != nil {
		t.Fatal(err)
	}
}

func TestRedeemCodeIssueRequiresBoundedCreditAndExpiry(t *testing.T) {
	now := time.Now()
	valid := RedeemCodeIssue{RequestID: "validation-issue", ExpectedRevision: "0", Amount: 0.05, MaxUses: 1, ExpiresAt: now.Add(time.Hour), Label: "QA"}
	if err := valid.Validate(now); err != nil {
		t.Fatal(err)
	}
	for _, amount := range []float64{0, -1, 10000.01, 0.001, math.NaN(), math.Inf(1)} {
		in := valid
		in.Amount = amount
		if in.Validate(now) == nil {
			t.Errorf("accepted invalid amount %v", amount)
		}
	}
	for _, uses := range []int{0, -1, 101} {
		in := valid
		in.MaxUses = uses
		if in.Validate(now) == nil {
			t.Errorf("accepted invalid maxUses %d", uses)
		}
	}
	for _, expiry := range []time.Time{now, now.Add(-time.Second), now.Add(91 * 24 * time.Hour)} {
		in := valid
		in.ExpiresAt = expiry
		if in.Validate(now) == nil {
			t.Errorf("accepted invalid expiry %v", expiry)
		}
	}
}
