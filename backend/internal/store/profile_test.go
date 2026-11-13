package store

import (
	"errors"
	"strings"
	"testing"
)

func TestNormalizeProfileDisplayName(t *testing.T) {
	tests := []struct {
		name, input, want string
		invalid           bool
	}{
		{name: "unicode trim", input: "\u3000 林默 \u00a0", want: "林默"},
		{name: "one character", input: "林", want: "林"},
		{name: "64 unicode characters", input: strings.Repeat("镜", 64), want: strings.Repeat("镜", 64)},
		{name: "64 emoji", input: strings.Repeat("🎬", 64), want: strings.Repeat("🎬", 64)},
		{name: "spaces inside", input: "Lin Mo", want: "Lin Mo"},
		{name: "empty", input: "\u3000 \t", invalid: true},
		{name: "over limit", input: strings.Repeat("镜", 65), invalid: true},
		{name: "line break", input: "林\n默", invalid: true},
		{name: "control", input: "林\x00默", invalid: true},
		{name: "invalid utf8", input: string([]byte{0xff}), invalid: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got, err := NormalizeProfileDisplayName(test.input)
			if test.invalid {
				if !errors.Is(err, ErrInvalidProfileDisplayName) {
					t.Fatalf("invalid display name returned %q, %v", got, err)
				}
				return
			}
			if err != nil || got != test.want {
				t.Fatalf("got %q, %v; want %q", got, err, test.want)
			}
		})
	}
}
