package store

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// GetSupplierOfferingExecution returns the supply configuration locked onto a task.
// It is store-internal and must never be serialized to a client response.
func (s *Store) GetSupplierOfferingExecution(ctx context.Context, offeringID string) (*SupplierOffering, error) {
	return getSupplierOfferingExecution(ctx, s.routeDB(), offeringID)
}

func getSupplierOfferingExecution(ctx context.Context, q routeQuerier, offeringID string) (*SupplierOffering, error) {
	// Direct tasks store supplier_executions.public_id. Resolve that immutable
	// snapshot first, while retaining the legacy offering lookup below.
	var direct SupplierOffering
	var resRaw, aspectRaw []byte
	err := q.QueryRow(ctx, `
SELECT e.public_id, COALESCE(o.public_id,''), supplier.public_id, supplier.code, supplier.name, supplier.base_url, supplier.auth_header,
       model.public_id, model.code, model.name, carrier.name, mode.public_id, mode.code, mode.name,
       COALESCE(o.name, e.workflow_code || ' ' || model.name), e.workflow_code, e.execution_type, e.api_model_code, e.api_version, e.workflow_code,
       e.adapter_code, e.enabled, e.health_status, e.quota_status, e.priority, e.min_duration_sec, e.max_duration_sec,
       e.resolutions, e.aspect_ratios, e.min_images, e.max_images, e.supports_generated_audio
FROM supplier_executions e
JOIN supplier_model_bindings b ON b.id=e.binding_id
JOIN suppliers supplier ON supplier.id=b.supplier_id
JOIN models model ON model.id=b.model_id
JOIN carriers carrier ON carrier.id=model.carrier_id
JOIN creation_modes mode ON mode.id=e.mode_id
LEFT JOIN supplier_offerings o ON o.id=e.legacy_offering_id
WHERE e.public_id=$1 OR o.public_id=$1
ORDER BY (e.public_id=$1) DESC LIMIT 1`, offeringID).Scan(
		&direct.ID, &direct.LegacyOfferingID, &direct.SupplierID, &direct.SupplierCode, &direct.SupplierName, &direct.SupplierBaseURL, &direct.SupplierAuthHeader,
		&direct.ModelID, &direct.ModelCode, &direct.ModelName, &direct.CarrierName, &direct.ModeID, &direct.ModeCode, &direct.ModeName,
		&direct.Name, &direct.UpstreamWorkflowID, &direct.ExecutionType, &direct.APIModelCode, &direct.APIVersion, &direct.WorkflowCode,
		&direct.AdapterCode, &direct.Enabled, &direct.HealthStatus, &direct.QuotaStatus, &direct.Priority, &direct.MinDurationSec, &direct.MaxDurationSec,
		&resRaw, &aspectRaw, &direct.MinImages, &direct.MaxImages, &direct.SupportsGeneratedAudio)
	if err == nil {
		direct.ExecutionID = direct.ID
		_ = json.Unmarshal(resRaw, &direct.Resolutions)
		_ = json.Unmarshal(aspectRaw, &direct.AspectRatios)
		return &direct, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	var item SupplierOffering
	var resolutions, aspects []byte
	err = q.QueryRow(ctx, `
SELECT o.public_id, supplier.public_id, supplier.code, supplier.name, supplier.base_url, supplier.auth_header,
       model.public_id, model.code, model.name, carrier.name, mode.public_id, mode.code, mode.name,
       o.name, o.upstream_workflow_id, o.execution_type, o.api_model_code, o.api_version, o.workflow_code, o.adapter_code, o.enabled, o.health_status, o.quota_status, o.priority,
       o.min_duration_sec, o.max_duration_sec, o.resolutions, o.aspect_ratios, o.min_images, o.max_images,
       o.supports_generated_audio
FROM supplier_offerings o
JOIN suppliers supplier ON supplier.id=o.supplier_id
JOIN models model ON model.id=o.model_id
JOIN carriers carrier ON carrier.id=model.carrier_id
JOIN creation_modes mode ON mode.id=o.mode_id
WHERE o.public_id=$1`, offeringID).Scan(
		&item.ID, &item.SupplierID, &item.SupplierCode, &item.SupplierName, &item.SupplierBaseURL, &item.SupplierAuthHeader,
		&item.ModelID, &item.ModelCode, &item.ModelName, &item.CarrierName, &item.ModeID, &item.ModeCode, &item.ModeName,
		&item.Name, &item.UpstreamWorkflowID, &item.ExecutionType, &item.APIModelCode, &item.APIVersion, &item.WorkflowCode,
		&item.AdapterCode, &item.Enabled, &item.HealthStatus, &item.QuotaStatus, &item.Priority,
		&item.MinDurationSec, &item.MaxDurationSec, &resolutions, &aspects, &item.MinImages, &item.MaxImages, &item.SupportsGeneratedAudio,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal(resolutions, &item.Resolutions)
	_ = json.Unmarshal(aspects, &item.AspectRatios)
	item.LegacyOfferingID = item.ID
	return &item, nil
}

func offeringMatches(offering SupplierOffering, in DirectRouteRequest) bool {
	if in.DurationSeconds < offering.MinDurationSec || in.DurationSeconds > offering.MaxDurationSec {
		return false
	}
	if in.GenerateAudio && !offering.SupportsGeneratedAudio {
		return false
	}
	if in.ReferenceAudioCount > ReferenceAudioCapacity(offering) {
		return false
	}
	// A configured minimum is a hard capability requirement. Treat an absent
	// reference list as zero so estimates cannot route a multi-image request to
	// an execution that will reject it later during submission.
	if offering.MinImages > 0 && in.ImageCount < offering.MinImages {
		return false
	}
	if offering.MaxImages > 0 && in.ImageCount > offering.MaxImages {
		return false
	}
	return includes(offering.Resolutions, in.Resolution) && includes(offering.AspectRatios, in.AspectRatio)
}

// hasBillableOfferingPair keeps the catalog from advertising a resolution that
// cannot be both procured and sold for the selected mode and model.
func (s *Store) hasBillableOfferingPair(ctx context.Context, modeID, modelID, offeringID, resolution string, generateAudio bool) (bool, error) {
	s, err := s.withVideoPricing(ctx)
	if err != nil {
		return false, err
	}
	var available bool
	err = s.routeDB().QueryRow(ctx, `
SELECT EXISTS(
  SELECT 1
  FROM supplier_cost_rules cost
	JOIN supplier_executions execution ON execution.id=cost.execution_id
	JOIN supplier_model_bindings binding ON binding.id=execution.binding_id
	JOIN models model ON model.id=binding.model_id AND model.public_id=$2
  LEFT JOIN retail_price_rules retail ON retail.mode_id=execution.mode_id
    AND retail.model_id IS NULL
    AND retail.resolution=$4 AND retail.generate_audio=$5
    AND retail.status='active' AND (retail.effective_from IS NULL OR retail.effective_from <= $7)
    AND (retail.effective_to IS NULL OR retail.effective_to > $7)
	WHERE execution.public_id=$3 AND execution.mode_id=(SELECT id FROM creation_modes WHERE public_id=$1)
    AND cost.resolution=$4 AND cost.generate_audio=$5
    AND cost.currency='CNY'
    AND cost.price_per_sec_peak BETWEEN 0 AND 99999999.9999
    AND cost.price_per_sec_offpeak BETWEEN 0 AND 99999999.9999
    AND cost.status='active' AND (cost.effective_from IS NULL OR cost.effective_from <= $7)
    AND (cost.effective_to IS NULL OR cost.effective_to > $7)
    AND ($6::boolean OR retail.id IS NOT NULL)
)`, modeID, modelID, offeringID, resolution, generateAudio, s.videoPricing.Settings.Enabled, s.videoPricing.Time).Scan(&available)
	if err == nil && available && s.videoPricing.Settings.Enabled {
		cost, _, _, costErr := s.findSupplierCost(ctx, offeringID, resolution, generateAudio)
		if errors.Is(costErr, errSupplierCostUnavailable) {
			return false, nil
		}
		if costErr != nil {
			return false, costErr
		}
		multiplier, _ := s.videoPricing.Settings.multiplierFor(modelID)
		_, available = videoUnitPrice(cost, multiplier)
	}
	return available, err
}

// CheapestAvailableRetailPrice is the overview-only reference price. Unlike
// the historical pricing table, it only considers combinations that can be
// quoted and executed by the current creation catalog.
func (s *Store) CheapestAvailableRetailPrice(ctx context.Context) (float64, bool, error) {
	return s.CheapestAvailableRetailPriceWithFallback(ctx, "")
}

// CheapestAvailableRetailPriceWithFallback is the overview-only reference
// price for the same execution catalog used by direct routing. The fallback
// token is intentionally limited to the configured AutoDL environment token;
// it is never returned to the client.
func (s *Store) CheapestAvailableRetailPriceWithFallback(ctx context.Context, tokenFallback string) (float64, bool, error) {
	s, err := s.withVideoPricing(ctx)
	if err != nil {
		return 0, false, err
	}
	if s.videoPricing.Settings.Enabled {
		return s.cheapestDynamicVideoPrice(ctx, tokenFallback)
	}
	tokenFallback = strings.TrimSpace(tokenFallback)
	rows, err := s.routeDB().Query(ctx, `
SELECT mode.public_id, model.public_id, MIN(retail.price_per_sec::float8)
FROM retail_price_rules retail
JOIN creation_modes mode ON mode.id=retail.mode_id AND mode.status='published'
JOIN supplier_executions execution ON execution.mode_id=mode.id
  AND execution.enabled AND execution.health_status NOT IN ('degraded', 'unavailable')
  AND execution.quota_status NOT IN ('unavailable', 'exhausted')
  AND execution.adapter_code='autodl_h3_v1'
  AND execution.execution_type='workflow'
  AND execution.resolutions ? retail.resolution
  AND (NOT retail.generate_audio OR execution.supports_generated_audio)
JOIN supplier_model_bindings binding ON binding.id=execution.binding_id AND binding.enabled AND binding.status='active'
JOIN models model ON model.id=binding.model_id AND model.enabled
JOIN carriers carrier ON carrier.id=model.carrier_id AND carrier.enabled
JOIN mode_model_policies policy ON policy.mode_id=mode.id AND policy.model_id=model.id AND policy.enabled
  AND (policy.preferred_execution_id IS NULL OR policy.preferred_execution_id=execution.id)
JOIN suppliers supplier ON supplier.id=binding.supplier_id AND supplier.enabled
  AND supplier.status NOT IN ('disabled', 'unavailable', 'degraded')
	JOIN supplier_cost_rules cost ON cost.execution_id=execution.id AND cost.resolution=retail.resolution
  AND cost.generate_audio=retail.generate_audio AND cost.status='active'
  AND cost.currency='CNY'
  AND cost.price_per_sec_peak BETWEEN 0 AND 99999999.9999
  AND cost.price_per_sec_offpeak BETWEEN 0 AND 99999999.9999
  AND (cost.effective_from IS NULL OR cost.effective_from <= $2)
  AND (cost.effective_to IS NULL OR cost.effective_to > $2)
WHERE retail.model_id IS NULL AND retail.status='active'
  AND (retail.effective_from IS NULL OR retail.effective_from <= $2)
  AND (retail.effective_to IS NULL OR retail.effective_to > $2)
	AND (supplier.token_encrypted <> '' OR (LOWER(supplier.code)='autodl' AND $1 <> ''))
GROUP BY mode.public_id,model.public_id`, tokenFallback, s.videoPricing.Time)
	if err != nil {
		return 0, false, err
	}
	type candidate struct {
		modeID, modelID string
		price           float64
	}
	var candidates []candidate
	for rows.Next() {
		var item candidate
		if err := rows.Scan(&item.modeID, &item.modelID, &item.price); err != nil {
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
		if valid && (!available || item.price < lowest) {
			lowest, available = item.price, true
		}
	}
	return lowest, available, nil
}

func includes(values []string, value string) bool {
	for _, item := range values {
		if item == value {
			return true
		}
	}
	return false
}

func supportedProviderAdapter(adapterCode string) bool {
	return adapterCode == "autodl_h3_v1"
}

func (s *Store) findSupplierCost(ctx context.Context, offeringID, resolution string, generateAudio bool) (float64, string, string, error) {
	var id, version string
	var peak, off float64
	var databaseNow time.Time
	var currency string
	var pricingTime any
	if s.videoPricing != nil {
		pricingTime = s.videoPricing.Time
	}
	err := s.routeDB().QueryRow(ctx, `
SELECT public_id, version, price_per_sec_peak::float8, price_per_sec_offpeak::float8, currency, COALESCE($4::timestamptz,NOW())
FROM supplier_cost_rules
WHERE (execution_id=(SELECT id FROM supplier_executions WHERE public_id=$1)
       OR (execution_id IS NULL AND offering_id=(SELECT id FROM supplier_offerings WHERE public_id=$1)))
  AND resolution=$2 AND generate_audio=$3
  AND status='active' AND (effective_from IS NULL OR effective_from <= COALESCE($4::timestamptz,NOW())) AND (effective_to IS NULL OR effective_to > COALESCE($4::timestamptz,NOW()))
ORDER BY updated_at DESC LIMIT 1`, offeringID, resolution, generateAudio, pricingTime).Scan(&id, &version, &peak, &off, &currency, &databaseNow)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, "", "", errSupplierCostUnavailable
	}
	if err != nil {
		return 0, "", "", err
	}
	if currency != "CNY" || math.IsNaN(peak) || math.IsNaN(off) || math.IsInf(peak, 0) || math.IsInf(off, 0) || peak < 0 || off < 0 {
		return 0, "", "", errSupplierCostUnavailable
	}
	if videoCostPeriod(databaseNow) == "peak" {
		return peak, id, version, nil
	}
	return off, id, version, nil
}
