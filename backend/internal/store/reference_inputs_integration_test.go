package store

import (
	"reflect"
	"testing"
)

func TestVideoReferenceValidationPrecedesChargesAndRetainsHistoricalReplayIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	textMode, firstLastMode, multiMode, modelID := testCatalogIDs(t, env)
	user := newIntegrationUser(t, env, 100)
	picture, err := env.store.CreateUpload(env.ctx, user.ID, "", "picture.png", "image/png", "unused-picture", 10)
	if err != nil {
		t.Fatal(err)
	}
	image := SourceRefItem{Type: "upload", ID: picture.ID}
	audios := make([]SourceRefItem, 3)
	for i := range audios {
		upload, err := env.store.CreateUpload(env.ctx, user.ID, "", "voice.wav", "audio/wav", "unused-audio", 10)
		if err != nil {
			t.Fatal(err)
		}
		audios[i] = SourceRefItem{Type: "upload", ID: upload.ID}
	}
	foreign := newIntegrationUser(t, env, 100)
	largeAudio, err := env.store.CreateUpload(env.ctx, user.ID, "", "large.wav", "audio/wav", "unused-large", 18<<20)
	if err != nil {
		t.Fatal(err)
	}
	large := SourceRefItem{Type: "upload", ID: largeAudio.ID}
	foreignAudio, err := env.store.CreateUpload(env.ctx, foreign.ID, "", "foreign.wav", "audio/wav", "unused", 10)
	if err != nil {
		t.Fatal(err)
	}
	type financialState struct {
		balance                float64
		tasks, orders, entries int
	}
	snapshot := func() financialState {
		t.Helper()
		var value financialState
		if err := env.pool.QueryRow(env.ctx, `SELECT
(SELECT balance::float8 FROM wallets WHERE user_id=$1),
(SELECT COUNT(*) FROM generation_tasks WHERE user_id=$1),
(SELECT COUNT(*) FROM consumption_orders WHERE user_id=$1),
(SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1)`, user.ID).Scan(&value.balance, &value.tasks, &value.orders, &value.entries); err != nil {
			t.Fatal(err)
		}
		return value
	}
	before := snapshot()
	for _, tc := range []struct {
		name, mode, prompt string
		meta               SourceMeta
		audio              bool
	}{
		{"audio_7", multiMode, "参考 <Audio 7>", SourceMeta{Refs: []SourceRefItem{image}, Audios: audios}, true},
		{"picture_2", multiMode, "参考 <Picture 2>", SourceMeta{Refs: []SourceRefItem{image}}, false},
		{"missing_audio", multiMode, "参考 <Audio 1>", SourceMeta{Refs: []SourceRefItem{image}}, true},
		{"four_audios", multiMode, "参考声音", SourceMeta{Refs: []SourceRefItem{image}, Audios: append(append([]SourceRefItem{}, audios...), audios[0])}, true},
		{"ambiguous_audio", multiMode, "参考声音", SourceMeta{Refs: []SourceRefItem{image}, Audio: &audios[0], Audios: audios}, true},
		{"audio_disabled", multiMode, "参考声音", SourceMeta{Refs: []SourceRefItem{image}, Audios: audios}, false},
		{"foreign_audio", multiMode, "参考 <Audio 1>", SourceMeta{Refs: []SourceRefItem{image}, Audios: []SourceRefItem{{Type: "upload", ID: foreignAudio.ID}}}, true},
		{"combined_media_size", multiMode, "参考 <Audio 1> <Audio 2> <Audio 3>", SourceMeta{Refs: []SourceRefItem{image}, Audios: []SourceRefItem{large, large, large}}, true},
		{"keyframe_audio", firstLastMode, "参考声音", SourceMeta{First: &image, Last: &image, Audios: audios}, false},
		{"text_audio", textMode, "参考声音", SourceMeta{Audios: audios}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := seededDirectRequest(tc.mode, modelID)
			request.GenerateAudio = tc.audio
			_, err := env.store.CreateTaskDirect(env.ctx, user.ID, DirectTaskInput{
				DirectRouteRequest: request, ClientRequestID: "invalid-reference-" + tc.name, Prompt: tc.prompt, SourceMeta: tc.meta,
			})
			if err == nil {
				t.Fatal("invalid reference accepted")
			}
			if after := snapshot(); after != before {
				t.Fatalf("invalid reference changed financial state: before=%+v after=%+v", before, after)
			}
		})
	}
	options, err := env.store.ResolveCreationOptions(env.ctx, multiMode, modelID)
	if err != nil || options.MaxReferenceAudios != 3 {
		t.Fatalf("verified multi-image audio capacity missing: options=%+v err=%v", options, err)
	}
	request := seededDirectRequest(multiMode, modelID)
	request.GenerateAudio = true
	in := DirectTaskInput{DirectRouteRequest: request, ClientRequestID: "valid-three-audios", Prompt: "<Picture 1> 参考 <Audio 1>、<Audio 2>、<Audio 3>", SourceMeta: SourceMeta{Refs: []SourceRefItem{image}, Audios: audios}}
	created, err := env.store.CreateTaskDirect(env.ctx, user.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	detail, err := env.store.GetClientTaskDetail(env.ctx, user.ID, created.Task.ID)
	if err != nil || !reflect.DeepEqual(detail.SourceMeta.Audios, audios) || detail.SourceMeta.Audio != nil || detail.Prompt != in.Prompt {
		t.Fatalf("ordered audio/prompt snapshot lost: detail=%+v err=%v", detail, err)
	}
	charged := snapshot()
	// Existing accepted keys are resolved before new input validation, including
	// old pending payloads that now contain invalid or unsupported references.
	in.Prompt = "<Audio 7>"
	in.SourceMeta.Audio = &audios[0]
	replayed, err := env.store.CreateTaskDirect(env.ctx, user.ID, in)
	if err != nil || !replayed.AlreadyDone || replayed.Task.ID != created.Task.ID || snapshot() != charged {
		t.Fatalf("historical replay was revalidated or charged: result=%+v err=%v", replayed, err)
	}
}
