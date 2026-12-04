package store

import "testing"

func TestTaskRecoveryRequiresVersionButKeepsLegacyContract(t *testing.T) {
	const version = "2026-12-01T11:06:23.123456Z"
	for _, action := range []string{"continue", "retry_delivery", "refund_accepted"} {
		in := TaskReconciliationInput{Action: action, Evidence: "已核对供应商任务记录和交付现状", Confirmed: true}
		if err := in.Validate(); err == nil {
			t.Fatalf("%s accepted without a version", action)
		}
		in.RecoveryVersion = "1764587183123456000"
		if err := in.Validate(); err == nil {
			t.Fatal("numeric timestamp accepted")
		}
		in.RecoveryVersion = version
		if err := in.Validate(); err != nil || in.RecoveryVersion != version {
			t.Fatalf("version lost exact database precision: %s %v", in.RecoveryVersion, err)
		}
		in.UpstreamTaskID = "different-provider-task"
		if err := in.Validate(); err == nil {
			t.Fatal("recovery accepted replacement provider ID")
		}
	}
	for _, action := range []string{"resume", "refund"} {
		in := TaskReconciliationInput{Action: action, Evidence: "按原有接口核对供应商受理状态", Confirmed: true}
		if action == "resume" {
			in.UpstreamTaskID = "verified-old-task"
		}
		if err := in.Validate(); err != nil {
			t.Fatalf("legacy %s now requires new fields: %v", action, err)
		}
	}
}
