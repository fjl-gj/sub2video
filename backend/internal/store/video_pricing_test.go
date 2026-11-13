package store

import (
	"errors"
	"math"
	"testing"
	"time"
)

func TestVideoPricingDefaultsAndValidation(t *testing.T) {
	cfg, err := decodeVideoPricingSettings("")
	if err != nil || cfg.Enabled || cfg.Revision != 0 || cfg.DefaultMultiplier != 1.2 || cfg.ModelOverrides == nil {
		t.Fatalf("unexpected missing-config defaults: %+v err=%v", cfg, err)
	}
	for _, value := range []float64{1, 1.2, 1.2345, 99.9999, 100} {
		in := DefaultVideoPricingSettings()
		in.DefaultMultiplier = value
		if err := ValidateVideoPricingSettings(&in); err != nil {
			t.Errorf("valid multiplier %v rejected: %v", value, err)
		}
	}
	for _, value := range []float64{0, -1, 0.9999, 100.0001, 1.00001, math.NaN(), math.Inf(1), math.Inf(-1)} {
		in := DefaultVideoPricingSettings()
		in.DefaultMultiplier = value
		if err := ValidateVideoPricingSettings(&in); !errors.Is(err, ErrInvalidVideoPricing) {
			t.Errorf("invalid multiplier %v accepted: %v", value, err)
		}
		in = DefaultVideoPricingSettings()
		in.ModelOverrides = []VideoPricingModelOverride{{ModelID: "mdl_h3", Multiplier: value}}
		if err := ValidateVideoPricingSettings(&in); !errors.Is(err, ErrInvalidVideoPricing) {
			t.Errorf("invalid override %v accepted: %v", value, err)
		}
	}
	for _, overrides := range [][]VideoPricingModelOverride{
		{{ModelID: "", Multiplier: 1.2}},
		{{ModelID: "mdl_h3", Multiplier: 1.2}, {ModelID: " mdl_h3 ", Multiplier: 1.3}},
	} {
		in := DefaultVideoPricingSettings()
		in.ModelOverrides = overrides
		if err := ValidateVideoPricingSettings(&in); !errors.Is(err, ErrInvalidVideoPricing) {
			t.Errorf("invalid overrides accepted: %+v err=%v", overrides, err)
		}
	}
	if _, err := decodeVideoPricingSettings(`{"defaultMultiplier":0}`); !errors.Is(err, ErrInvalidVideoPricing) {
		t.Fatalf("invalid saved config must fail closed: %v", err)
	}
	if _, err := decodeVideoPricingSettings(`{broken`); !errors.Is(err, ErrInvalidVideoPricing) {
		t.Fatalf("malformed saved config must fail closed: %v", err)
	}
}

func TestVideoPricingModelOverrideAndUnitRounding(t *testing.T) {
	cfg := DefaultVideoPricingSettings()
	cfg.Enabled, cfg.Revision = true, 7
	cfg.ModelOverrides = []VideoPricingModelOverride{{ModelID: "mdl_override", Multiplier: 1.2345}}
	for _, tc := range []struct {
		model, source        string
		cost, k, unit, total float64
	}{
		{"mdl_global", "global", 0.04, 1.2, 0.048, 0.24},
		{"mdl_override", "model", 0.04, 1.2345, 0.0494, 0.25},
		{"mdl_global", "global", 0.0305, 1.2, 0.0366, 0.18},
	} {
		route := &ResolvedRoute{Mode: &CreationMode{ID: "mode"}, Model: &CreationCatalogModel{ID: tc.model}, CostPerSecond: tc.cost}
		if err := applyVideoPricing(route, cfg); err != nil {
			t.Fatal(err)
		}
		if route.Multiplier != tc.k || route.MultiplierSource != tc.source || route.PricingRevision != 7 || route.Retail.PricePerSecond != tc.unit || videoTotalPrice(route.Retail.PricePerSecond, 5) != tc.total {
			t.Fatalf("unexpected dynamic pricing: route=%+v retail=%+v", route, route.Retail)
		}
	}
	for _, tc := range []struct{ cost, k, want float64 }{
		{0.0001, 1.5, 0.0002},
		{0.0001, 1.4999, 0.0001},
		{0.0329, 1.5, 0.0494},
		{0.0329, 1.4999, 0.0493},
		{99999999.9999, 1, 99999999.9999},
	} {
		if got, ok := videoUnitPrice(tc.cost, tc.k); !ok || got != tc.want {
			t.Errorf("videoUnitPrice(%v,%v)=%v,%t want=%v", tc.cost, tc.k, got, ok, tc.want)
		}
	}
	for _, tc := range []struct{ cost, k float64 }{
		{99999999.9999, 1.0001}, {99999999, 100}, {math.Inf(1), 1.2}, {math.NaN(), 1.2}, {-1, 1.2},
	} {
		if _, ok := videoUnitPrice(tc.cost, tc.k); ok {
			t.Errorf("unrepresentable unit price accepted: %+v", tc)
		}
	}
	retail := &RetailPriceRule{PricePerSecond: 0.03}
	fixed := &ResolvedRoute{Retail: retail}
	if err := applyVideoPricing(fixed, DefaultVideoPricingSettings()); err != nil || fixed.Retail != retail || fixed.PricingMode != "fixed" {
		t.Fatalf("disabled config must preserve fixed retail: %+v err=%v", fixed, err)
	}
}

func TestVideoTotalPriceExactHalfCentAndLargeAmounts(t *testing.T) {
	for _, tc := range []struct {
		unit     float64
		duration int
		want     float64
	}{
		{0.0494, 5, 0.25}, {0.0494, 60, 2.96},
		{0.0001, 50, 0.01}, {0.0001, 49, 0}, {0.0101, 50, 0.51},
		{90000000, 60, 5400000000}, {99999999.9999, 60, 5999999999.99},
	} {
		got := videoTotalPrice(tc.unit, tc.duration)
		if got != tc.want {
			t.Errorf("videoTotalPrice(%v,%d)=%v want=%v", tc.unit, tc.duration, got, tc.want)
		}
		if err := validateVideoExpectedTotal(&ResolvedRoute{PricingMode: "cost_multiplier", Total: tc.want}, &got); err != nil {
			t.Errorf("exact confirmed total rejected: %v", err)
		}
	}
}

func TestVideoCostPeriodShanghaiBoundaries(t *testing.T) {
	for _, tc := range []struct{ at, period string }{
		{"2026-11-13T00:00:00+08:00", "offpeak"},
		{"2026-11-13T07:59:59.999999999+08:00", "offpeak"},
		{"2026-11-13T08:00:00+08:00", "peak"},
		{"2026-11-13T23:59:59.999999999+08:00", "peak"},
		{"2026-11-12T23:59:59Z", "offpeak"},
		{"2026-11-13T00:00:00Z", "peak"},
		{"2026-11-13T16:00:00Z", "offpeak"},
	} {
		at, err := time.Parse(time.RFC3339Nano, tc.at)
		if err != nil {
			t.Fatal(err)
		}
		if got := videoCostPeriod(at); got != tc.period {
			t.Errorf("time=%s period=%s want=%s", tc.at, got, tc.period)
		}
	}
}

func TestVideoExpectedTotalRequiresExactConfirmedCents(t *testing.T) {
	route := &ResolvedRoute{PricingMode: "cost_multiplier", Total: 0.24}
	if err := validateVideoExpectedTotal(route, nil); !errors.Is(err, ErrVideoPriceChanged) {
		t.Fatalf("missing confirmation accepted: %v", err)
	}
	for _, total := range []float64{0.24, 0.24000000000000002} {
		if err := validateVideoExpectedTotal(route, &total); err != nil {
			t.Errorf("valid confirmation %v rejected: %v", total, err)
		}
	}
	for _, total := range []float64{0.23, 0.25, 0.241, -0.24, math.NaN(), math.Inf(1)} {
		if err := validateVideoExpectedTotal(route, &total); !errors.Is(err, ErrVideoPriceChanged) {
			t.Errorf("invalid confirmation %v accepted: %v", total, err)
		}
	}
	if err := validateVideoExpectedTotal(&ResolvedRoute{PricingMode: "fixed"}, nil); err != nil {
		t.Fatalf("disabled pricing must keep old clients compatible: %v", err)
	}
	fixed := &ResolvedRoute{PricingMode: "fixed", Total: 0.3}
	oldConfirmation := 0.24
	if err := validateVideoExpectedTotal(fixed, &oldConfirmation); !errors.Is(err, ErrVideoPriceChanged) {
		t.Fatalf("switching to fixed pricing must honor confirmed amount: %v", err)
	}
	matching := 0.3
	if err := validateVideoExpectedTotal(fixed, &matching); err != nil {
		t.Fatalf("matching fixed confirmation rejected: %v", err)
	}
}
