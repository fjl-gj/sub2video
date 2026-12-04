package store

import (
	"errors"
	"strings"
	"testing"
)

func TestProjectRolesValidation(t *testing.T) {
	profile := func() ProjectRole { return ProjectRole{ID: "role_linfeng", Name: "林峰"} }
	for _, tc := range []struct {
		name  string
		roles []ProjectRole
		valid bool
	}{
		{"empty collection", nil, true},
		{"native voice without media", []ProjectRole{{ID: "role_linfeng", Name: "林峰", VoiceDescription: "沉稳青年男声"}}, true},
		{"distinct people may share a cast picture", []ProjectRole{
			{ID: "role_a", Name: "林峰", ImageSources: []SourceRefItem{{Type: "asset", ID: "ast_cast"}}},
			{ID: "role_b", Name: "柳如烟", ImageSources: []SourceRefItem{{Type: "asset", ID: "ast_cast"}}},
		}, true},
		{"unicode limits count characters", []ProjectRole{{ID: "role_a", Name: strings.Repeat("人", 64), Description: strings.Repeat("景", 1000), VoiceDescription: strings.Repeat("声", 500)}}, true},
		{"duplicate identity", []ProjectRole{profile(), profile()}, false},
		{"missing identity", []ProjectRole{{Name: "林峰"}}, false},
		{"blank name", []ProjectRole{{ID: "role_a", Name: " \n "}}, false},
		{"oversized name", []ProjectRole{{ID: "role_a", Name: strings.Repeat("人", 65)}}, false},
		{"oversized description", []ProjectRole{{ID: "role_a", Name: "林峰", Description: strings.Repeat("景", 1001)}}, false},
		{"oversized voice", []ProjectRole{{ID: "role_a", Name: "林峰", VoiceDescription: strings.Repeat("声", 501)}}, false},
		{"role limit", make([]ProjectRole, MaxProjectRoles+1), false},
		{"picture limit", []ProjectRole{{ID: "role_a", Name: "林峰", ImageSources: make([]SourceRefItem, MaxProjectRoleImages+1)}}, false},
		{"duplicate picture", []ProjectRole{{ID: "role_a", Name: "林峰", ImageSources: []SourceRefItem{{Type: "asset", ID: "ast_a"}, {Type: "asset", ID: "ast_a"}}}}, false},
		{"URL is not an identity", []ProjectRole{{ID: "role_a", Name: "林峰", ImageSources: []SourceRefItem{{Type: "upload", ID: "https://example.test/image.png"}}}}, false},
		{"unsupported image source", []ProjectRole{{ID: "role_a", Name: "林峰", ImageSources: []SourceRefItem{{Type: "url", ID: "image_a"}}}}, false},
		{"asset audio is outside the input contract", []ProjectRole{{ID: "role_a", Name: "林峰", AudioSource: &SourceRefItem{Type: "asset", ID: "ast_audio"}}}, false},
		{"missing audio identity", []ProjectRole{{ID: "role_a", Name: "林峰", AudioSource: &SourceRefItem{Type: "upload"}}}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateProjectRoles(tc.roles)
			if (err == nil) != tc.valid {
				t.Fatalf("valid=%v err=%v", tc.valid, err)
			}
			if err != nil && !errors.Is(err, ErrProjectRolesInvalid) {
				t.Fatalf("unexpected error type: %v", err)
			}
		})
	}
}
