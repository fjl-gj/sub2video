package main

import "testing"

func TestParseServiceRole(t *testing.T) {
	cases := []struct {
		raw        string
		want       serviceRole
		wantAPI    bool
		wantWorker bool
		wantErr    bool
	}{
		{raw: "", want: roleAll, wantAPI: true, wantWorker: true},
		{raw: "all", want: roleAll, wantAPI: true, wantWorker: true},
		{raw: "API", want: roleAPI, wantAPI: true, wantWorker: false},
		{raw: " worker ", want: roleWorker, wantAPI: false, wantWorker: true},
		{raw: "scheduler", wantErr: true},
	}
	for _, tc := range cases {
		got, err := parseServiceRole(tc.raw)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("parseServiceRole(%q) expected error, got %q", tc.raw, got)
			}
			continue
		}
		if err != nil {
			t.Fatalf("parseServiceRole(%q) unexpected error: %v", tc.raw, err)
		}
		if got != tc.want || got.runsAPI() != tc.wantAPI || got.runsWorker() != tc.wantWorker {
			t.Fatalf("parseServiceRole(%q) = %q (api=%v worker=%v), want %q (api=%v worker=%v)",
				tc.raw, got, got.runsAPI(), got.runsWorker(), tc.want, tc.wantAPI, tc.wantWorker)
		}
	}
}
