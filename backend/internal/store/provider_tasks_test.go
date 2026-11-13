package store

import "testing"

func TestProviderParameterRejectionDoesNotCountAgainstSupplierHealth(t *testing.T) {
	for _, tt := range []struct {
		name   string
		reason string
		counts bool
	}{
		{name: "confirmed parameter rejection", reason: "autodl submit failed status=200 code=RequestParameterIsWrong msg=audio reference exceeds limit", counts: false},
		{name: "reconciled parameter rejection", reason: "管理员核对：供应商明确未受理，终止并退款：autodl submit failed status=200 code=RequestParameterIsWrong msg=audio reference exceeds limit", counts: false},
		{name: "generic parameter wording", reason: "参数处理异常", counts: true},
		{name: "unverified status", reason: "autodl submit failed status=400 code=RequestParameterIsWrong msg=bad input", counts: true},
		{name: "outage with same code", reason: "autodl submit failed status=500 code=RequestParameterIsWrong msg=error", counts: true},
		{name: "different adapter", reason: "another submit failed status=200 code=RequestParameterIsWrong msg=bad input", counts: true},
		{name: "different code", reason: "autodl submit failed status=200 code=RequestParameterIsWrongOther msg=error", counts: true},
		{name: "rejection marker echoed by outage", reason: "autodl submit failed status=503 code=Unavailable msg=autodl submit failed status=200 code=RequestParameterIsWrong msg=echoed prompt", counts: true},
		{name: "supplier outage", reason: "autodl submit failed status=503 code=Unavailable msg=unavailable", counts: true},
		{name: "existing storage exclusion", reason: "对象存储交付失败", counts: false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := providerFailureCountsHealth(tt.reason); got != tt.counts {
				t.Fatalf("counts health=%v want=%v", got, tt.counts)
			}
		})
	}
}
