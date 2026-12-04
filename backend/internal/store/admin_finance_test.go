package store

import "testing"

func TestMaskedRedeemCode(t *testing.T) {
	for _, test := range []struct{ code, want string }{
		{"S2V-SECRET-1234", "…1234"},
		{"1234", "••••"},
		{"", "••••"},
		{"历史兑换码甲乙丙丁", "…甲乙丙丁"},
	} {
		if got := maskedRedeemCode(test.code); got != test.want {
			t.Errorf("masked code=%q want=%q", got, test.want)
		}
	}
}

func TestAdminFinancePagination(t *testing.T) {
	page, size := adminFinancePage(-1, 0)
	if page != 1 || size != 20 {
		t.Fatalf("default page=%d size=%d", page, size)
	}
	page, size = adminFinancePage(int(^uint(0)>>1), 500)
	if page != 100000 || size != 100 {
		t.Fatalf("bounded page=%d size=%d", page, size)
	}
}
