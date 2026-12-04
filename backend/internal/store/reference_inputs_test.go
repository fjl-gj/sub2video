package store

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestReferenceAudioContractsAndWorkflowCapacity(t *testing.T) {
	audio := SourceRefItem{Type: "upload", ID: "voice"}
	for _, raw := range []string{`{"audio":{"type":"upload","id":"voice"}}`, `{"audios":[{"type":"upload","id":"voice"}]}`} {
		var meta SourceMeta
		if err := json.Unmarshal([]byte(raw), &meta); err != nil {
			t.Fatal(err)
		}
		if err := ValidateReferenceAudioShape(meta); err != nil || !reflect.DeepEqual(meta.ReferenceAudios(), []SourceRefItem{audio}) || meta.Empty() {
			t.Fatalf("lost audio contract %s: %+v %v", raw, meta, err)
		}
	}
	for _, meta := range []SourceMeta{
		{Audio: &audio, Audios: []SourceRefItem{}},
		{Audio: &audio, Audios: []SourceRefItem{audio}},
		{Audios: []SourceRefItem{audio, audio, audio, audio}},
		{Audios: []SourceRefItem{audio, {}}},
	} {
		if err := ValidateReferenceAudioShape(meta); err == nil {
			t.Fatalf("invalid audio shape accepted: %+v", meta)
		}
	}
	for _, workflow := range []string{"minimax_h3_zm_u08", "minimax_h3_zm_u24", "minimax_h3_zm_u30", "minimax_h3_lightx2v", "minimax_h3_lightx2v_no_pic", "unknown"} {
		want := 0
		if strings.Contains(workflow, "zm_u") {
			want = 3
		}
		offering := SupplierOffering{ExecutionType: "workflow", WorkflowCode: workflow, SupportsGeneratedAudio: true}
		if got := ReferenceAudioCapacity(offering); got != want {
			t.Fatalf("%s capacity=%d want=%d", workflow, got, want)
		}
		offering.ExecutionType = "api"
		if ReferenceAudioCapacity(offering) != 0 {
			t.Fatal("unverified API reference audio advertised")
		}
	}
}

func TestPromptReferencesRequireOccupiedOneBasedSlots(t *testing.T) {
	image := SourceRefItem{Type: "upload", ID: "picture"}
	audio := SourceRefItem{Type: "upload", ID: "voice"}
	meta := SourceMeta{Refs: []SourceRefItem{image, image}, Audios: []SourceRefItem{audio, audio, audio}}
	for _, tc := range []struct {
		prompt string
		valid  bool
	}{
		{"普通对白多句：一、二、三、四，不表示四份音频", true},
		{"<Picture 1> 与 <picture 2>，<Audio 1> <AUDIO 3> <Audio 3>", true},
		{"@图片2 使用 @音频3 的音色", true},
		{"<Picture 3>", false},
		{"<Audio 4>", false},
		{"<Audio 7>", false},
		{"<Audio 0>", false},
		{"<Audio -1>", false},
		{"<Audio +1>", false},
		{"<Audio NaN>", false},
		{"<Audio 1.5>", false},
		{"<Audio>", false},
		{"<Audio 9999999999999999999999999999>", false},
		{"@图片0", false},
		{"@音频-1", false},
		{"@音频4", false},
		{"@已移除音频2", false},
		{"@已移除图片1", false},
	} {
		t.Run(tc.prompt, func(t *testing.T) {
			if err := ValidatePromptReferences("multi_image_to_video", tc.prompt, meta); (err == nil) != tc.valid {
				t.Fatalf("valid=%v err=%v", tc.valid, err)
			}
		})
	}
	meta.Audios[1] = SourceRefItem{}
	if err := ValidatePromptReferences("multi_image_to_video", "<Audio 2>", meta); err == nil {
		t.Fatal("empty occupied slot accepted")
	}
	if err := ValidatePromptReferences("first_last_frame_to_video", "<Picture 2>", SourceMeta{First: &image, Last: &image}); err != nil {
		t.Fatalf("first/last positions are picture 1/2: %v", err)
	}
	if err := ValidatePromptReferences("multi_image_to_video", "<Audio 1>", SourceMeta{Refs: []SourceRefItem{image}, Audio: &audio}); err != nil {
		t.Fatalf("legacy single audio must remain reference 1: %v", err)
	}
}

func TestCreationReferenceValidationRejectsIncompatibleAudio(t *testing.T) {
	image := SourceRefItem{Type: "upload", ID: "picture"}
	audio := SourceRefItem{Type: "upload", ID: "voice"}
	meta := SourceMeta{Refs: []SourceRefItem{image}, Audios: []SourceRefItem{audio, audio, audio}}
	if err := ValidateCreationReferences("multi_image_to_video", "<Picture 1><Audio 3>", meta, true, 3); err != nil {
		t.Fatal(err)
	}
	if err := ValidateCreationReferences("multi_image_to_video", "声音", meta, false, 3); err == nil {
		t.Fatal("reference audio accepted with sound disabled")
	}
	if err := ValidateCreationReferences("multi_image_to_video", "声音", meta, true, 0); err == nil {
		t.Fatal("reference audio accepted by unsupported workflow")
	}
	if err := ValidateCreationReferences("text_to_video", "<Audio 1>", SourceMeta{Audios: []SourceRefItem{audio}}, true, 0); err == nil {
		t.Fatal("text workflow accepted reference audio")
	}
}
