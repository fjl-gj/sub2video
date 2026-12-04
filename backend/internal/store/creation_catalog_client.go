package store

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
)

// ListClientCreationCatalog returns the client-safe creation catalog using
// only credentials persisted on suppliers. The runtime-aware variant below
// is used by the HTTP handler when a provider credential is supplied through
// process configuration (for example SUB2VIDEO_AUTODL_TOKEN).
func (s *Store) ListClientCreationCatalog(ctx context.Context) (*CreationCatalog, error) {
	return s.ListClientCreationCatalogWithFallback(ctx, "")
}

// ListClientCreationCatalogWithFallback keeps catalog availability aligned
// with direct routing. A non-empty fallback is an internal credential hint;
// it is never serialized to the client or exposed in the catalog DTO.
func (s *Store) ListClientCreationCatalogWithFallback(ctx context.Context, tokenFallback string) (*CreationCatalog, error) {
	s, err := s.withVideoPricing(ctx)
	if err != nil {
		return nil, err
	}
	tokenFallback = strings.TrimSpace(tokenFallback)
	catalog := &CreationCatalog{}
	rows, err := s.routeDB().Query(ctx, `
SELECT public_id, code, name, description, status, sort_order
FROM creation_modes WHERE status='published' ORDER BY sort_order, code`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var item CreationMode
		if err := rows.Scan(&item.ID, &item.Code, &item.Name, &item.Description, &item.Status, &item.SortOrder); err != nil {
			rows.Close()
			return nil, err
		}
		catalog.Modes = append(catalog.Modes, item)
	}
	rows.Close()

	rows, err = s.routeDB().Query(ctx, `
SELECT DISTINCT c.public_id, c.code, c.name, c.description, c.enabled, c.sort_order
FROM carriers c
JOIN models m ON m.carrier_id=c.id AND m.enabled
JOIN mode_model_policies p ON p.model_id=m.id AND p.enabled
JOIN creation_modes mode ON mode.id=p.mode_id AND mode.status='published'
JOIN supplier_model_bindings binding ON binding.model_id=m.id AND binding.enabled AND binding.status='active'
JOIN supplier_executions execution ON execution.binding_id=binding.id AND execution.mode_id=p.mode_id
  AND (p.preferred_execution_id IS NULL OR p.preferred_execution_id=execution.id)
  AND execution.enabled AND execution.health_status NOT IN ('degraded', 'unavailable')
  AND execution.quota_status NOT IN ('unavailable','exhausted')
  AND execution.execution_type='workflow'
  AND execution.adapter_code='autodl_h3_v1'
JOIN suppliers s ON s.id=binding.supplier_id AND s.enabled
  AND s.status NOT IN ('disabled', 'unavailable', 'degraded')
  AND (s.token_encrypted <> '' OR ($1 <> '' AND lower(s.code)='autodl'))
JOIN supplier_cost_rules cost ON cost.execution_id=execution.id AND cost.status='active'
  AND cost.currency='CNY'
  AND cost.price_per_sec_peak BETWEEN 0 AND 99999999.9999
  AND cost.price_per_sec_offpeak BETWEEN 0 AND 99999999.9999
  AND execution.resolutions ? cost.resolution
  AND (NOT cost.generate_audio OR execution.supports_generated_audio)
  AND (cost.effective_from IS NULL OR cost.effective_from <= $3)
  AND (cost.effective_to IS NULL OR cost.effective_to > $3)
LEFT JOIN retail_price_rules r ON r.model_id IS NULL AND r.mode_id=p.mode_id AND r.status='active'
  AND r.resolution=cost.resolution AND r.generate_audio=cost.generate_audio
  AND (r.effective_from IS NULL OR r.effective_from <= $3)
  AND (r.effective_to IS NULL OR r.effective_to > $3)
WHERE c.enabled AND ($2::boolean OR r.id IS NOT NULL)
ORDER BY c.sort_order, c.code`, tokenFallback, s.videoPricing.Settings.Enabled, s.videoPricing.Time)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var item Carrier
		if err := rows.Scan(&item.ID, &item.Code, &item.Name, &item.Description, &item.Enabled, &item.SortOrder); err != nil {
			rows.Close()
			return nil, err
		}
		catalog.Carriers = append(catalog.Carriers, item)
	}
	rows.Close()

	rows, err = s.routeDB().Query(ctx, `
SELECT m.public_id, c.public_id, c.code, c.name, m.code, m.name, m.description,
       array_agg(DISTINCT mode.code ORDER BY mode.code)
FROM models m
JOIN carriers c ON c.id=m.carrier_id AND c.enabled
JOIN mode_model_policies p ON p.model_id=m.id AND p.enabled
JOIN creation_modes mode ON mode.id=p.mode_id AND mode.status='published'
JOIN supplier_model_bindings binding ON binding.model_id=m.id AND binding.enabled AND binding.status='active'
JOIN supplier_executions execution ON execution.binding_id=binding.id AND execution.mode_id=mode.id
  AND (p.preferred_execution_id IS NULL OR p.preferred_execution_id=execution.id)
  AND execution.enabled AND execution.health_status NOT IN ('degraded', 'unavailable')
  AND execution.quota_status NOT IN ('unavailable','exhausted')
  AND execution.execution_type='workflow'
  AND execution.adapter_code='autodl_h3_v1'
JOIN suppliers supplier ON supplier.id=binding.supplier_id AND supplier.enabled
  AND supplier.status NOT IN ('disabled', 'unavailable', 'degraded')
  AND (supplier.token_encrypted <> '' OR ($1 <> '' AND lower(supplier.code)='autodl'))
JOIN supplier_cost_rules cost ON cost.execution_id=execution.id AND cost.status='active'
  AND cost.currency='CNY'
  AND cost.price_per_sec_peak BETWEEN 0 AND 99999999.9999
  AND cost.price_per_sec_offpeak BETWEEN 0 AND 99999999.9999
  AND execution.resolutions ? cost.resolution
  AND (NOT cost.generate_audio OR execution.supports_generated_audio)
  AND (cost.effective_from IS NULL OR cost.effective_from <= $3)
  AND (cost.effective_to IS NULL OR cost.effective_to > $3)
LEFT JOIN retail_price_rules retail ON retail.model_id IS NULL AND retail.mode_id=mode.id AND retail.status='active'
  AND retail.resolution=cost.resolution AND retail.generate_audio=cost.generate_audio
  AND (retail.effective_from IS NULL OR retail.effective_from <= $3)
  AND (retail.effective_to IS NULL OR retail.effective_to > $3)
WHERE m.enabled AND ($2::boolean OR retail.id IS NOT NULL)
GROUP BY m.public_id, c.public_id, c.code, c.name, m.code, m.name, m.description, m.sort_order
ORDER BY c.code, m.sort_order, m.code`, tokenFallback, s.videoPricing.Settings.Enabled, s.videoPricing.Time)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var item CreationCatalogModel
		if err := rows.Scan(&item.ID, &item.CarrierID, &item.CarrierCode, &item.CarrierName, &item.Code, &item.Name, &item.Description, &item.Modes); err != nil {
			rows.Close()
			return nil, err
		}
		catalog.Models = append(catalog.Models, item)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	{
		models := make([]CreationCatalogModel, 0, len(catalog.Models))
		carriers := make(map[string]bool)
		for _, model := range catalog.Models {
			modes := make([]string, 0, len(model.Modes))
			for _, mode := range catalog.Modes {
				if !includes(model.Modes, mode.Code) {
					continue
				}
				available, e := s.hasAnyBillableVideoExecution(ctx, mode.ID, model.ID, tokenFallback)
				if e != nil {
					return nil, e
				}
				if available {
					modes = append(modes, mode.Code)
				}
			}
			if len(modes) > 0 {
				model.Modes = modes
				models = append(models, model)
				carriers[model.CarrierID] = true
			}
		}
		catalog.Models = models
		filteredCarriers := make([]Carrier, 0, len(catalog.Carriers))
		for _, carrier := range catalog.Carriers {
			if carriers[carrier.ID] {
				filteredCarriers = append(filteredCarriers, carrier)
			}
		}
		catalog.Carriers = filteredCarriers
	}
	return catalog, nil
}

func (s *Store) ResolveCreationOptions(ctx context.Context, modeID, modelID string) (*CreationOptions, error) {
	return s.ResolveCreationOptionsWithFallback(ctx, modeID, modelID, "")
}

// ResolveCreationOptionsWithFallback uses the same internal credential
// fallback as direct estimate/submission routing. The returned options remain
// client-safe capability data only.
func (s *Store) ResolveCreationOptionsWithFallback(ctx context.Context, modeID, modelID, tokenFallback string) (*CreationOptions, error) {
	s, err := s.withVideoPricing(ctx)
	if err != nil {
		return nil, err
	}
	mode, err := s.getCreationMode(ctx, modeID)
	if err != nil {
		return nil, err
	}
	if mode.Status != "published" {
		return nil, errors.New("创作模式未开放")
	}
	if modelID == "" {
		modelID, err = s.recommendedModelIDWithFallback(ctx, mode.ID, tokenFallback)
		if err != nil {
			return nil, err
		}
	}
	supported, err := s.modelSupportsMode(ctx, mode.ID, modelID)
	if err != nil {
		return nil, err
	}
	if !supported {
		return nil, errors.New("该模型不支持当前创作模式")
	}
	offerings, err := s.listDirectOfferingsWithFallback(ctx, mode.ID, modelID, tokenFallback)
	if err != nil {
		return nil, err
	}
	if len(offerings) == 0 {
		return nil, errors.New("当前模型暂无可用供给")
	}
	options := &CreationOptions{DefaultDuration: 5, DefaultResolution: "768P"}
	if err := s.routeDB().QueryRow(ctx, `SELECT default_duration,default_resolution FROM mode_model_policies WHERE mode_id=(SELECT id FROM creation_modes WHERE public_id=$1) AND model_id=(SELECT id FROM models WHERE public_id=$2)`, mode.ID, modelID).Scan(&options.DefaultDuration, &options.DefaultResolution); err != nil {
		return nil, err
	}
	durations := map[int]bool{}
	resolutions := map[string]bool{}
	aspects := map[string]bool{}
	for _, offering := range offerings {
		nonAudioAvailable := false
		for _, value := range offering.Resolutions {
			withoutAudio, err := s.hasBillableOfferingPair(ctx, mode.ID, modelID, offering.ID, value, false)
			if err != nil {
				return nil, err
			}
			withAudio := false
			if offering.SupportsGeneratedAudio {
				withAudio, err = s.hasBillableOfferingPair(ctx, mode.ID, modelID, offering.ID, value, true)
				if err != nil {
					return nil, err
				}
			}
			if !withoutAudio && !withAudio {
				continue
			}
			resolutions[value], nonAudioAvailable = true, true
			if withAudio {
				options.SupportsGeneratedAudio = true
				if capacity := ReferenceAudioCapacity(offering); capacity > options.MaxReferenceAudios {
					options.MaxReferenceAudios = capacity
				}
			}
		}
		if !nonAudioAvailable {
			continue
		}
		for n := offering.MinDurationSec; n <= offering.MaxDurationSec && n <= 60; n++ {
			durations[n] = true
		}
		for _, value := range offering.AspectRatios {
			aspects[value] = true
		}
		if offering.MinImages > 0 && (options.MinImages == 0 || offering.MinImages < options.MinImages) {
			options.MinImages = offering.MinImages
		}
		if offering.MaxImages > options.MaxImages {
			options.MaxImages = offering.MaxImages
		}
	}
	for value := range durations {
		options.Durations = append(options.Durations, value)
	}
	for value := range resolutions {
		options.Resolutions = append(options.Resolutions, value)
	}
	for value := range aspects {
		options.AspectRatios = append(options.AspectRatios, value)
	}
	sort.Ints(options.Durations)
	sort.Strings(options.Resolutions)
	sort.Strings(options.AspectRatios)
	if mode.Code == "first_last_frame_to_video" {
		options.MinImages, options.MaxImages = 2, 2
	}
	if len(options.Resolutions) == 0 || len(options.Durations) == 0 || len(options.AspectRatios) == 0 {
		return nil, errors.New("当前模型暂无可用供给")
	}
	defaultDurationAvailable := false
	for _, duration := range options.Durations {
		defaultDurationAvailable = defaultDurationAvailable || duration == options.DefaultDuration
	}
	if !defaultDurationAvailable {
		options.DefaultDuration = options.Durations[0]
	}
	if !includes(options.Resolutions, options.DefaultResolution) {
		options.DefaultResolution = options.Resolutions[0]
	}
	return options, nil
}

// creationSourceConstraints is the material-validation boundary shared by
// direct submission and historical quote consumption. It has no price,
// expiry, or persisted quote identity.
type creationSourceConstraints struct {
	ModeCode  string
	MinImages int
	MaxImages int
}

func validateModeInput(ctx context.Context, s *Store, userID int64, constraints creationSourceConstraints, prompt string, meta *SourceMeta) error {
	if strings.TrimSpace(prompt) == "" {
		return ErrPromptRequired
	}
	if meta == nil {
		meta = &SourceMeta{}
	}
	if err := ValidateCreationSourceShape(constraints.ModeCode, *meta); err != nil {
		return err
	}
	if err := ValidatePromptReferences(constraints.ModeCode, prompt, *meta); err != nil {
		return err
	}
	for _, audio := range meta.ReferenceAudios() {
		if err := s.validateReferenceAudioSource(ctx, userID, &audio); err != nil {
			return err
		}
	}
	switch constraints.ModeCode {
	case "text_to_video":
		return nil
	case "first_last_frame_to_video":
		if meta.First == nil || meta.Last == nil {
			return errors.New("首尾帧生成视频需要首帧和尾帧")
		}
		if err := s.validateSourceRefItem(ctx, userID, meta.First); err != nil {
			return err
		}
		return s.validateSourceRefItem(ctx, userID, meta.Last)
	case "multi_image_to_video":
		minimum := constraints.MinImages
		if minimum < 1 {
			minimum = 1
		}
		if len(meta.Refs) < minimum {
			return fmt.Errorf("多图生成视频至少需要 %d 张参考图", minimum)
		}
		if constraints.MaxImages > 0 && len(meta.Refs) > constraints.MaxImages {
			return fmt.Errorf("参考图最多 %d 张", constraints.MaxImages)
		}
		for i := range meta.Refs {
			if err := s.validateSourceRefItem(ctx, userID, &meta.Refs[i]); err != nil {
				return err
			}
		}
		return nil
	default:
		return errors.New("不支持的创作模式")
	}
}

func sourceFromMeta(modeCode string, meta SourceMeta) (string, string) {
	if modeCode == "first_last_frame_to_video" && meta.First != nil {
		return meta.First.Type, meta.First.ID
	}
	if modeCode == "multi_image_to_video" && len(meta.Refs) > 0 {
		return meta.Refs[0].Type, meta.Refs[0].ID
	}
	return "text", ""
}

func (s *Store) getCreationMode(ctx context.Context, publicID string) (*CreationMode, error) {
	var item CreationMode
	err := s.routeDB().QueryRow(ctx, `SELECT public_id, code, name, description, status, sort_order FROM creation_modes WHERE public_id=$1`, publicID).Scan(&item.ID, &item.Code, &item.Name, &item.Description, &item.Status, &item.SortOrder)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

func (s *Store) getCatalogModel(ctx context.Context, publicID string) (*CreationCatalogModel, error) {
	var item CreationCatalogModel
	err := s.routeDB().QueryRow(ctx, `
SELECT m.public_id, c.public_id, c.code, c.name, m.code, m.name, m.description
FROM models m JOIN carriers c ON c.id=m.carrier_id
WHERE m.public_id=$1 AND m.enabled AND c.enabled`, publicID).Scan(&item.ID, &item.CarrierID, &item.CarrierCode, &item.CarrierName, &item.Code, &item.Name, &item.Description)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errors.New("模型不存在或未启用")
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

func (s *Store) modelSupportsMode(ctx context.Context, modeID, modelID string) (bool, error) {
	var ok bool
	err := s.routeDB().QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM mode_model_policies WHERE mode_id=(SELECT id FROM creation_modes WHERE public_id=$1) AND model_id=(SELECT id FROM models WHERE public_id=$2) AND enabled)`, modeID, modelID).Scan(&ok)
	return ok, err
}

func (s *Store) recommendedModelID(ctx context.Context, modeID string) (string, error) {
	return s.recommendedModelIDWithFallback(ctx, modeID, "")
}

func (s *Store) recommendedModelIDWithFallback(ctx context.Context, modeID, tokenFallback string) (string, error) {
	ids, err := s.recommendedModelIDsWithFallback(ctx, modeID, tokenFallback)
	if err != nil {
		return "", err
	}
	if len(ids) == 0 {
		return "", errors.New("当前模式暂无可用模型")
	}
	return ids[0], nil
}

func (s *Store) recommendedModelIDs(ctx context.Context, modeID string) ([]string, error) {
	return s.recommendedModelIDsWithFallback(ctx, modeID, "")
}

func (s *Store) recommendedModelIDsWithFallback(ctx context.Context, modeID, tokenFallback string) ([]string, error) {
	s, err := s.withVideoPricing(ctx)
	if err != nil {
		return nil, err
	}
	tokenFallback = strings.TrimSpace(tokenFallback)
	rows, err := s.routeDB().Query(ctx, `
SELECT m.public_id
FROM mode_model_policies p
JOIN models m ON m.id=p.model_id AND m.enabled
JOIN carriers c ON c.id=m.carrier_id AND c.enabled
WHERE p.mode_id=(SELECT id FROM creation_modes WHERE public_id=$1 AND status='published') AND p.enabled
  AND EXISTS (
    SELECT 1
    FROM supplier_executions execution
    JOIN supplier_model_bindings binding ON binding.id=execution.binding_id
      AND binding.model_id=m.id AND binding.enabled AND binding.status='active'
    JOIN suppliers supplier ON supplier.id=binding.supplier_id
      AND supplier.enabled
      AND supplier.status NOT IN ('disabled', 'unavailable', 'degraded')
      AND (supplier.token_encrypted <> '' OR (LOWER(supplier.code)='autodl' AND $2 <> ''))
    JOIN supplier_cost_rules cost ON cost.execution_id=execution.id
      AND cost.status='active'
	      AND cost.currency='CNY'
	      AND cost.price_per_sec_peak BETWEEN 0 AND 99999999.9999
	      AND cost.price_per_sec_offpeak BETWEEN 0 AND 99999999.9999
	      AND (cost.effective_from IS NULL OR cost.effective_from <= $4)
	      AND (cost.effective_to IS NULL OR cost.effective_to > $4)
	      AND execution.resolutions ? cost.resolution
	      AND (NOT cost.generate_audio OR execution.supports_generated_audio)
	    LEFT JOIN retail_price_rules retail ON retail.mode_id=execution.mode_id AND retail.model_id IS NULL
      AND retail.resolution=cost.resolution AND retail.generate_audio=cost.generate_audio
      AND retail.status='active'
	      AND (retail.effective_from IS NULL OR retail.effective_from <= $4)
	      AND (retail.effective_to IS NULL OR retail.effective_to > $4)
    WHERE execution.mode_id=p.mode_id
          AND (p.preferred_execution_id IS NULL OR p.preferred_execution_id=execution.id)
	      AND ($3::boolean OR retail.id IS NOT NULL)
      AND execution.enabled AND execution.health_status NOT IN ('degraded', 'unavailable')
      AND execution.quota_status NOT IN ('unavailable', 'exhausted')
      AND execution.execution_type='workflow'
      AND execution.adapter_code='autodl_h3_v1'
  )
GROUP BY m.public_id
ORDER BY MIN(p.recommendation_rank), m.public_id`, modeID, tokenFallback, s.videoPricing.Settings.Enabled, s.videoPricing.Time)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	{
		filtered := make([]string, 0, len(ids))
		for _, id := range ids {
			available, err := s.hasAnyBillableVideoExecution(ctx, modeID, id, tokenFallback)
			if err != nil {
				return nil, err
			}
			if available {
				filtered = append(filtered, id)
			}
		}
		ids = filtered
	}
	return ids, nil
}
