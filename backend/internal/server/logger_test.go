package server

import "testing"

func TestSanitizeRequestPathRedactsSensitiveParams(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{
			in:   "/api/v1/client/tasks?page=1&limit=20",
			want: "/api/v1/client/tasks?page=1&limit=20",
		},
		{
			in:   "/api/v1/client/assets/ast_1?access_token=eyJhbGciOiJIUzI1NiJ9.secret&download=1",
			want: "/api/v1/client/assets/ast_1?access_token=[REDACTED]&download=1",
		},
		{
			in:   "/api/v1/auth/reset-password?Token=abc123&code=998877",
			want: "/api/v1/auth/reset-password?Token=[REDACTED]&code=[REDACTED]",
		},
		{
			in:   "/health",
			want: "/health",
		},
	}
	for _, tc := range cases {
		if got := SanitizeRequestPath(tc.in); got != tc.want {
			t.Fatalf("SanitizeRequestPath(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
