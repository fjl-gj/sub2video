package store

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

const MaxReferenceAudios = 3
const MaxReferenceMediaBytes int64 = 50 << 20

// ReferenceAudioCapacity is restricted to verified workflow input contracts;
// generated sound capability alone does not prove reference input support.
func ReferenceAudioCapacity(offering SupplierOffering) int {
	if offering.ExecutionType != "workflow" || !offering.SupportsGeneratedAudio {
		return 0
	}
	workflow := offering.WorkflowCode
	if workflow == "" {
		workflow = offering.UpstreamWorkflowID
	}
	switch workflow {
	case "minimax_h3_zm_u08", "minimax_h3_zm_u24", "minimax_h3_zm_u30":
		return MaxReferenceAudios
	default:
		return 0
	}
}

// ValidateReferenceMediaSize uses the owned metadata already available in the
// submission transaction. It never reads media or contacts object storage.
// Older assets without byte metadata remain subject to the worker's actual
// read limit; known sizes must not be allowed to create a doomed charge.
func (s *Store) ValidateReferenceMediaSize(ctx context.Context, userID int64, offering SupplierOffering, meta SourceMeta) error {
	workflow := offering.WorkflowCode
	if workflow == "" {
		workflow = offering.UpstreamWorkflowID
	}
	switch workflow {
	case "minimax_h3_lightx2v", "minimax_h3_zm_u08", "minimax_h3_zm_u24", "minimax_h3_zm_u30":
	default:
		return nil
	}
	refs := append([]SourceRefItem{}, meta.Refs...)
	if meta.First != nil {
		refs = append(refs, *meta.First)
	}
	if meta.Last != nil {
		refs = append(refs, *meta.Last)
	}
	refs = append(refs, meta.Extras...)
	refs = append(refs, meta.ReferenceAudios()...)
	remaining := MaxReferenceMediaBytes
	for _, ref := range refs {
		var size int64
		switch ref.Type {
		case "upload":
			upload, err := s.GetUpload(ctx, userID, ref.ID)
			if err != nil {
				return errors.New("上传素材不存在")
			}
			size = upload.SizeBytes
		case "asset":
			asset, _, err := s.FindUserAsset(ctx, userID, ref.ID)
			if err != nil {
				return errors.New("资产素材不存在")
			}
			size = asset.SizeBytes
		default:
			return errors.New("不支持的素材来源")
		}
		if size > remaining {
			return errors.New("参考图片与音频合计不能超过 50 MiB，请减少素材后重试")
		}
		if size > 0 {
			remaining -= size
		}
	}
	return nil
}

func ValidateReferenceAudioShape(meta SourceMeta) error {
	if meta.Audio != nil && meta.Audios != nil {
		return errors.New("参考音频不能同时使用 audio 和 audios，请重新选择音频")
	}
	if len(meta.ReferenceAudios()) > MaxReferenceAudios {
		return fmt.Errorf("参考音频最多 %d 份", MaxReferenceAudios)
	}
	for i, ref := range meta.ReferenceAudios() {
		if strings.TrimSpace(ref.ID) == "" {
			return fmt.Errorf("参考音频 %d 缺少有效素材", i+1)
		}
	}
	return nil
}

// ValidateCreationReferences also runs for estimates, whose references may
// still be local placeholders. Submission separately checks their ownership.
func ValidateCreationReferences(modeCode, prompt string, meta SourceMeta, generateAudio bool, maxAudios int) error {
	if err := ValidateCreationSourceShape(modeCode, meta); err != nil {
		return err
	}
	if meta.HasReferenceAudio() && !generateAudio {
		return errors.New("上传参考音频需要启用音频设置")
	}
	if len(meta.ReferenceAudios()) > maxAudios {
		if maxAudios == 0 {
			return errors.New("当前创作模式不支持参考音频")
		}
		return fmt.Errorf("参考音频最多 %d 份", maxAudios)
	}
	return ValidatePromptReferences(modeCode, prompt, meta)
}

var nativeReferencePattern = regexp.MustCompile(`(?i)<\s*(Picture|Audio)\b([^<>]*)>`)
var localReferencePattern = regexp.MustCompile(`@(图片|音频)([+-]?[0-9]+)`)
var removedReferencePattern = regexp.MustCompile(`@已移除(?:图片|音频)[0-9]+`)
var referenceOrdinalPattern = regexp.MustCompile(`^[0-9]+$`)

// ValidatePromptReferences preserves the prompt verbatim. Repeated mentions
// refer to the same occupied input; dialogue count is unrelated to audio slots.
func ValidatePromptReferences(modeCode, prompt string, meta SourceMeta) error {
	if removedReferencePattern.MatchString(prompt) {
		return errors.New("提示词引用的素材已移除，请重新插入引用或删除对应标记")
	}
	images := meta.Refs
	if modeCode == "first_last_frame_to_video" {
		images = make([]SourceRefItem, 2)
		if meta.First != nil {
			images[0] = *meta.First
		}
		if meta.Last != nil {
			images[1] = *meta.Last
		}
	} else if modeCode == "text_to_video" {
		images = nil
	}
	validate := func(token, kind, ordinal string) error {
		refs, label := images, "图片"
		if strings.EqualFold(kind, "Audio") || kind == "音频" {
			refs, label = meta.ReferenceAudios(), "音频"
		}
		ordinal = strings.TrimSpace(ordinal)
		number, err := strconv.Atoi(ordinal)
		if err != nil || number < 1 || !referenceOrdinalPattern.MatchString(ordinal) {
			return fmt.Errorf("提示词中的%s引用 %s 编号不合法，请使用从 1 开始的素材编号", label, token)
		}
		if number > len(refs) || strings.TrimSpace(refs[number-1].ID) == "" {
			return fmt.Errorf("提示词中的%s引用 %s 没有对应素材，请重新选择引用", label, token)
		}
		return nil
	}
	for _, match := range nativeReferencePattern.FindAllStringSubmatch(prompt, -1) {
		if err := validate(match[0], match[1], match[2]); err != nil {
			return err
		}
	}
	for _, match := range localReferencePattern.FindAllStringSubmatch(prompt, -1) {
		if err := validate(match[0], match[1], match[2]); err != nil {
			return err
		}
	}
	return nil
}
