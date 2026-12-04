package store

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
)

var ErrModelRoutingConflict = errors.New("工作流设置已更新，请重新读取后再保存")

// The optional argument preserves selection for old model-policy callers.
// An explicit nil preference is AUTO; a nonempty execution ID is FIXED.
type ModelRoutingSelection struct {
	PreferredExecutionID  *string
	ExpectedRevision      int64
	SupplierTokenFallback string
}

func knownH3Workflow(code string) bool {
	switch code {
	case "minimax_h3_lightx2v_no_pic", "minimax_h3_lightx2v", "minimax_h3_zm_u08", "minimax_h3_zm_u24", "minimax_h3_zm_u30":
		return true
	default:
		return false
	}
}

func validateFixedExecutionCapabilities(offering SupplierOffering) error {
	if offering.ExecutionType != "workflow" || offering.AdapterCode != "autodl_h3_v1" {
		return errors.New("所选工作流执行类型或适配器不受支持")
	}
	maxDuration, minImages, maxImages := 15, 0, 0
	withAudio := false
	switch offering.WorkflowCode {
	case "minimax_h3_lightx2v_no_pic":
		if offering.ModeCode != "text_to_video" {
			return errors.New("所选工作流不属于当前创作模式")
		}
	case "minimax_h3_lightx2v":
		if offering.ModeCode != "first_last_frame_to_video" {
			return errors.New("所选工作流不属于当前创作模式")
		}
		maxDuration, minImages, maxImages = 10, 2, 2
	case "minimax_h3_zm_u08", "minimax_h3_zm_u24", "minimax_h3_zm_u30":
		if offering.ModeCode != "multi_image_to_video" {
			return errors.New("所选工作流不属于当前创作模式")
		}
		minImages, maxImages, withAudio = 1, 9, true
	default:
		return errors.New("所选工作流尚未验证，暂不可固定使用")
	}
	if offering.MinDurationSec < 1 || offering.MaxDurationSec < offering.MinDurationSec || offering.MaxDurationSec > maxDuration ||
		len(offering.Resolutions) == 0 || len(offering.AspectRatios) == 0 || offering.SupportsGeneratedAudio && !withAudio {
		return errors.New("所选工作流的时长、分辨率、画幅或音频配置不符合已验证能力")
	}
	resolutions, aspects := []string{"480P", "768P"}, []string{"16:9", "9:16", "1:1"}
	if offering.WorkflowCode == "minimax_h3_zm_u30" {
		resolutions, aspects = append(resolutions, "960P"), []string{"16:9", "9:16"}
	}
	for _, resolution := range offering.Resolutions {
		if !includes(resolutions, resolution) {
			return errors.New("所选工作流的分辨率超出已验证能力")
		}
	}
	for _, aspect := range offering.AspectRatios {
		if !includes(aspects, aspect) {
			return errors.New("所选工作流的画幅超出已验证能力")
		}
	}
	// Historical first/last executions used 0 for unrestricted image counts;
	// the public mode still requires exactly two images before routing.
	if minImages == 2 && offering.MinImages == 0 && offering.MaxImages == 0 {
		return nil
	}
	if minImages == 0 {
		if offering.MinImages != 0 || offering.MaxImages != 0 {
			return errors.New("所选工作流不支持参考图片")
		}
	} else if offering.MinImages < minImages || offering.MaxImages < offering.MinImages || offering.MaxImages > maxImages {
		return errors.New("所选工作流的参考图片数量配置不合法")
	}
	return nil
}

func (s *Store) validatePreferredExecution(ctx context.Context, modeID, modelID, executionID, tokenFallback string, defaultDuration int, defaultResolution string) (int64, error) {
	executionID = strings.TrimSpace(executionID)
	if executionID == "" {
		return 0, errors.New("请选择有效工作流，或选择自动路由")
	}
	offering, err := s.GetSupplierOfferingExecution(ctx, executionID)
	if err != nil {
		return 0, err
	}
	if offering.ID != executionID || offering.ExecutionID == "" || offering.ModeID != modeID || offering.ModelID != modelID {
		return 0, errors.New("所选工作流不属于当前模型和创作模式")
	}
	if err := validateFixedExecutionCapabilities(*offering); err != nil {
		return 0, err
	}
	var internalID int64
	err = s.routeDB().QueryRow(ctx, `SELECT execution.id FROM supplier_executions execution
JOIN supplier_model_bindings binding ON binding.id=execution.binding_id AND binding.enabled AND binding.status='active'
JOIN suppliers supplier ON supplier.id=binding.supplier_id AND supplier.enabled AND supplier.status NOT IN ('disabled','degraded','unavailable')
JOIN models model ON model.id=binding.model_id AND model.enabled
JOIN carriers carrier ON carrier.id=model.carrier_id AND carrier.enabled
JOIN creation_modes mode ON mode.id=execution.mode_id AND mode.status='published'
WHERE execution.public_id=$1 AND execution.enabled AND execution.health_status NOT IN ('degraded','unavailable')
AND execution.quota_status NOT IN ('unavailable','exhausted')
AND (supplier.token_encrypted<>'' OR (LOWER(supplier.code)='autodl' AND $2<>''))`, executionID, strings.TrimSpace(tokenFallback)).Scan(&internalID)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, errors.New("所选工作流当前不可用，请核对启用状态和供应商配置")
	} else if err != nil {
		return 0, err
	}
	if defaultDuration < offering.MinDurationSec || defaultDuration > offering.MaxDurationSec || !includes(offering.Resolutions, defaultResolution) {
		return 0, errors.New("默认时长或分辨率不在所选工作流能力范围内")
	}
	available := false
	for _, resolution := range offering.Resolutions {
		for _, audio := range []bool{false, true} {
			if audio && !offering.SupportsGeneratedAudio {
				continue
			}
			billable, err := s.hasBillableOfferingPair(ctx, modeID, modelID, offering.ID, resolution, audio)
			if err != nil {
				return 0, err
			}
			available = available || billable
		}
	}
	if !available {
		return 0, errors.New("所选工作流缺少有效成本或售价，暂不可固定使用")
	}
	return internalID, nil
}
