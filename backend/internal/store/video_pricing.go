package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var ErrVideoPricingConflict = errors.New("视频价格配置已更新，请刷新后重试")
var ErrInvalidVideoPricing = errors.New("视频价格配置无效")
var ErrVideoPriceChanged = errors.New("视频价格已更新，请重新预估后确认")

const videoPricingSettingsKey = "video_pricing_config"

type VideoPricingModelOverride struct {
	ModelID    string  `json:"modelId"`
	Multiplier float64 `json:"multiplier"`
}

type VideoPricingSettings struct {
	Revision          int64                       `json:"revision"`
	Enabled           bool                        `json:"enabled"`
	DefaultMultiplier float64                     `json:"defaultMultiplier"`
	ModelOverrides    []VideoPricingModelOverride `json:"modelOverrides"`
}

func DefaultVideoPricingSettings() VideoPricingSettings {
	return VideoPricingSettings{DefaultMultiplier: 1.2, ModelOverrides: []VideoPricingModelOverride{}}
}

func validVideoMultiplier(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && value >= 1 && value <= 100 &&
		math.Abs(value*10000-math.Round(value*10000)) < 1e-7
}

func ValidateVideoPricingSettings(in *VideoPricingSettings) error {
	if in.Revision < 0 || in.Revision == math.MaxInt64 || !validVideoMultiplier(in.DefaultMultiplier) {
		return fmt.Errorf("%w：系数须为1至100之间且最多4位小数", ErrInvalidVideoPricing)
	}
	in.ModelOverrides = append([]VideoPricingModelOverride{}, in.ModelOverrides...)
	seen := make(map[string]bool, len(in.ModelOverrides))
	for i := range in.ModelOverrides {
		item := &in.ModelOverrides[i]
		item.ModelID = strings.TrimSpace(item.ModelID)
		if item.ModelID == "" || len(item.ModelID) > 64 || seen[item.ModelID] || !validVideoMultiplier(item.Multiplier) {
			return fmt.Errorf("%w：模型覆盖须唯一，系数须为1至100之间且最多4位小数", ErrInvalidVideoPricing)
		}
		seen[item.ModelID] = true
	}
	return nil
}

func decodeVideoPricingSettings(raw string) (VideoPricingSettings, error) {
	out := DefaultVideoPricingSettings()
	if raw == "" {
		return out, nil
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return VideoPricingSettings{}, fmt.Errorf("%w：无法读取已保存配置", ErrInvalidVideoPricing)
	}
	if err := ValidateVideoPricingSettings(&out); err != nil {
		return VideoPricingSettings{}, err
	}
	return out, nil
}

func (s *Store) GetVideoPricingSettings(ctx context.Context) (VideoPricingSettings, error) {
	raw, err := s.GetSetting(ctx, videoPricingSettingsKey)
	if err != nil {
		return VideoPricingSettings{}, err
	}
	return decodeVideoPricingSettings(raw)
}

func (s *Store) SaveVideoPricingSettings(ctx context.Context, in VideoPricingSettings) (VideoPricingSettings, error) {
	if err := ValidateVideoPricingSettings(&in); err != nil {
		return VideoPricingSettings{}, err
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return VideoPricingSettings{}, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('sub2video:video-pricing'))`); err != nil {
		return VideoPricingSettings{}, err
	}
	var raw string
	err = tx.QueryRow(ctx, `SELECT value FROM settings WHERE key=$1 FOR UPDATE`, videoPricingSettingsKey).Scan(&raw)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return VideoPricingSettings{}, err
	}
	current, err := decodeVideoPricingSettings(raw)
	if err != nil {
		return VideoPricingSettings{}, err
	}
	if in.Revision != current.Revision {
		return VideoPricingSettings{}, ErrVideoPricingConflict
	}
	if len(in.ModelOverrides) > 0 {
		ids := make([]string, len(in.ModelOverrides))
		for i := range in.ModelOverrides {
			ids[i] = in.ModelOverrides[i].ModelID
		}
		var count int
		if err = tx.QueryRow(ctx, `SELECT COUNT(*) FROM models WHERE public_id=ANY($1::text[])`, ids).Scan(&count); err != nil {
			return VideoPricingSettings{}, err
		}
		if count != len(ids) {
			return VideoPricingSettings{}, fmt.Errorf("%w：覆盖模型不存在", ErrInvalidVideoPricing)
		}
	}
	in.Revision = current.Revision + 1
	encoded, err := json.Marshal(in)
	if err != nil {
		return VideoPricingSettings{}, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()`, videoPricingSettingsKey, string(encoded)); err != nil {
		return VideoPricingSettings{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return VideoPricingSettings{}, err
	}
	return in, nil
}

func (in VideoPricingSettings) multiplierFor(modelID string) (float64, string) {
	for _, item := range in.ModelOverrides {
		if item.ModelID == modelID {
			return item.Multiplier, "model"
		}
	}
	return in.DefaultMultiplier, "global"
}

// A request-scoped Store copy pins configuration and one database clock value.
// It is never assigned to the shared Store or reused by another request.
type videoPricingContext struct {
	Settings VideoPricingSettings
	Time     time.Time
}

func (s *Store) withVideoPricing(ctx context.Context) (*Store, error) {
	if s.videoPricing != nil {
		return s, nil
	}
	var raw string
	var at time.Time
	if err := s.routeDB().QueryRow(ctx, `SELECT clock_timestamp(), COALESCE((SELECT value FROM settings WHERE key=$1),'')`, videoPricingSettingsKey).Scan(&at, &raw); err != nil {
		return nil, err
	}
	cfg, err := decodeVideoPricingSettings(raw)
	if err != nil {
		return nil, err
	}
	scoped := *s
	scoped.videoPricing = &videoPricingContext{Settings: cfg, Time: at}
	return &scoped, nil
}

// Current supplier billing uses China Standard Time (UTC+8). A fixed location
// also works on minimal production hosts without an installed zoneinfo bundle.
var videoPricingLocation = time.FixedZone("Asia/Shanghai", 8*60*60)

func videoCostPeriod(at time.Time) string {
	if at.In(videoPricingLocation).Hour() >= 8 {
		return "peak"
	}
	return "offpeak"
}

func applyVideoPricing(route *ResolvedRoute, cfg VideoPricingSettings) error {
	if !cfg.Enabled {
		route.PricingMode, route.MultiplierSource = "fixed", "fixed"
		return nil
	}
	multiplier, source := cfg.multiplierFor(route.Model.ID)
	unitPrice, ok := videoUnitPrice(route.CostPerSecond, multiplier)
	if !ok {
		return ErrInvalidVideoPricing
	}
	route.PricingMode, route.MultiplierSource = "cost_multiplier", source
	route.Multiplier, route.PricingRevision = multiplier, cfg.Revision
	route.Retail = &RetailPriceRule{
		ID: videoPricingSettingsKey, Version: strconv.FormatInt(cfg.Revision, 10),
		ModeID: route.Mode.ID, ModelID: route.Model.ID, Name: "视频成本加成售价", Status: "active", PricePerSecond: unitPrice,
	}
	return nil
}

func videoUnitPrice(cost, multiplier float64) (float64, bool) {
	if !validVideoMultiplier(multiplier) || math.IsNaN(cost) || math.IsInf(cost, 0) || cost < 0 || cost > 99999999.9999 {
		return 0, false
	}
	// Both procurement NUMERIC(12,4) and validated multipliers have at most
	// four decimals. Their integer product fits int64 even at the configured
	// maxima, so half-up rounding does not depend on binary float boundaries.
	product := int64(math.Round(cost*10000)) * int64(math.Round(multiplier*10000))
	units := product / 10000
	if product%10000 >= 5000 {
		units++
	}
	return float64(units) / 10000, units <= 999999999999
}

// The validated unit price has four decimals and duration is at most 60s.
// Keep total rounding in integers as well, including large valid prices.
func videoTotalPrice(unitPrice float64, durationSeconds int) float64 {
	units := int64(math.Round(unitPrice*10000)) * int64(durationSeconds)
	return float64((units+50)/100) / 100
}

func validateVideoExpectedTotal(route *ResolvedRoute, expected *float64) error {
	if route.PricingMode != "cost_multiplier" && expected == nil {
		return nil
	}
	if expected == nil || math.IsNaN(*expected) || math.IsInf(*expected, 0) || *expected < 0 ||
		math.Abs(*expected-math.Round(*expected*100)/100) > 1e-9 || math.Abs(*expected-route.Total) > 1e-9 {
		return ErrVideoPriceChanged
	}
	return nil
}

func (s *Store) cheapestDynamicVideoPrice(ctx context.Context, tokenFallback string) (float64, bool, error) {
	rows, err := s.routeDB().Query(ctx, `
SELECT mode.public_id,model.public_id,
       MIN(CASE WHEN $3::boolean THEN cost.price_per_sec_peak ELSE cost.price_per_sec_offpeak END)::float8
FROM supplier_executions execution
JOIN creation_modes mode ON mode.id=execution.mode_id AND mode.status='published'
JOIN supplier_model_bindings binding ON binding.id=execution.binding_id AND binding.enabled AND binding.status='active'
JOIN models model ON model.id=binding.model_id AND model.enabled
JOIN carriers carrier ON carrier.id=model.carrier_id AND carrier.enabled
JOIN mode_model_policies policy ON policy.mode_id=mode.id AND policy.model_id=model.id AND policy.enabled
  AND (policy.preferred_execution_id IS NULL OR policy.preferred_execution_id=execution.id)
JOIN suppliers supplier ON supplier.id=binding.supplier_id AND supplier.enabled
  AND supplier.status NOT IN ('disabled','unavailable','degraded')
JOIN supplier_cost_rules cost ON cost.execution_id=execution.id AND cost.status='active'
  AND cost.currency='CNY'
  AND cost.price_per_sec_peak BETWEEN 0 AND 99999999.9999
  AND cost.price_per_sec_offpeak BETWEEN 0 AND 99999999.9999
  AND execution.resolutions ? cost.resolution
  AND (NOT cost.generate_audio OR execution.supports_generated_audio)
  AND (cost.effective_from IS NULL OR cost.effective_from <= $2)
  AND (cost.effective_to IS NULL OR cost.effective_to > $2)
WHERE execution.enabled AND execution.health_status NOT IN ('degraded','unavailable')
  AND execution.quota_status NOT IN ('unavailable','exhausted')
  AND execution.execution_type='workflow' AND execution.adapter_code='autodl_h3_v1'
  AND (supplier.token_encrypted<>'' OR (LOWER(supplier.code)='autodl' AND $1<>''))
GROUP BY mode.public_id,model.public_id`, strings.TrimSpace(tokenFallback), s.videoPricing.Time, videoCostPeriod(s.videoPricing.Time) == "peak")
	if err != nil {
		return 0, false, err
	}
	type candidate struct {
		modeID, modelID string
		cost            float64
	}
	var candidates []candidate
	for rows.Next() {
		var item candidate
		if err = rows.Scan(&item.modeID, &item.modelID, &item.cost); err != nil {
			rows.Close()
			return 0, false, err
		}
		candidates = append(candidates, item)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return 0, false, err
	}
	var lowest float64
	available := false
	for _, item := range candidates {
		valid, err := s.hasAnyBillableVideoExecution(ctx, item.modeID, item.modelID, tokenFallback)
		if err != nil {
			return 0, false, err
		}
		if !valid {
			continue
		}
		k, _ := s.videoPricing.Settings.multiplierFor(item.modelID)
		price, ok := videoUnitPrice(item.cost, k)
		if !ok {
			continue
		}
		if !available || price < lowest {
			lowest, available = price, true
		}
	}
	return lowest, available, nil
}

func (s *Store) hasAnyBillableVideoExecution(ctx context.Context, modeID, modelID, tokenFallback string) (bool, error) {
	offerings, err := s.listDirectOfferingsWithFallback(ctx, modeID, modelID, tokenFallback)
	if err != nil {
		return false, err
	}
	for _, offering := range offerings {
		for _, resolution := range offering.Resolutions {
			for _, audio := range []bool{false, true} {
				if audio && !offering.SupportsGeneratedAudio {
					continue
				}
				available, err := s.hasBillableOfferingPair(ctx, modeID, modelID, offering.ID, resolution, audio)
				if err != nil {
					return false, err
				}
				if available {
					return true, nil
				}
			}
		}
	}
	return false, nil
}
