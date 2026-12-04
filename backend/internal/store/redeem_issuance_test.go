package store

import (
	"strings"
	"testing"
	"time"
)

func TestRedeemIssuanceIdentityValidation(t *testing.T) {
	valid := RedeemCodeIssue{RequestID: "a1-b2-c3-d4", ExpectedRevision: "0", Amount: 1, MaxUses: 1, ExpiresAt: time.Now().Add(time.Hour)}
	for _, id := range []string{"", "a b", "用户", "../a", strings.Repeat("a", 129)} {
		in := valid
		in.RequestID = id
		if err := in.Validate(time.Now()); err == nil {
			t.Errorf("accepted request ID %q", id)
		}
	}
	for _, revision := range []string{"", "-1", "+0", "00", "1.5", "9223372036854775808"} {
		in := valid
		in.ExpectedRevision = revision
		if err := in.Validate(time.Now()); err == nil {
			t.Errorf("accepted revision %q", revision)
		}
	}
	if err := valid.Validate(time.Now()); err != nil {
		t.Fatal(err)
	}
}
