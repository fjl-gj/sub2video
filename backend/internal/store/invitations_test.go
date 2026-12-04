package store

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"testing"
)

func TestInvitationPolicyBounds(t *testing.T) {
	base := InvitationPolicy{UserInviteLimit: 3, UserInviteDays: 7}
	for _, p := range []InvitationPolicy{base, {UserInviteLimit: 0, UserInviteDays: 1}, {UserInviteLimit: 100, UserInviteCredit: 10000, UserInviteDays: 90}, {UserInviteLimit: 1, UserInviteCredit: 0.01, UserInviteDays: 7}} {
		if err := p.Validate(); err != nil {
			t.Fatalf("valid policy %+v: %v", p, err)
		}
	}
	for _, credit := range []float64{-0.01, 10000.01, 1.001, math.NaN(), math.Inf(1), math.Inf(-1)} {
		p := base
		p.UserInviteCredit = credit
		if !errors.Is(p.Validate(), ErrInviteInput) {
			t.Fatalf("invalid credit %v accepted", credit)
		}
	}
	for _, bounds := range [][2]int{{-1, 7}, {101, 7}, {3, 0}, {3, 91}} {
		p := base
		p.UserInviteLimit, p.UserInviteDays = bounds[0], bounds[1]
		if !errors.Is(p.Validate(), ErrInviteInput) {
			t.Fatalf("invalid bounds %+v accepted", p)
		}
	}
}

func TestInvitationCodeCanonicalHashAndPrivateResponse(t *testing.T) {
	code := "S2I-1234567890ABCDEF1234567890ABCDEF"
	hash, ok := inviteHash(code)
	other, lowerOK := inviteHash("  " + strings.ToLower(code) + "\n")
	if !ok || !lowerOK || hash != other || len(hash) != 64 || strings.Contains(hash, code) {
		t.Fatalf("unexpected canonical hash %q/%q", hash, other)
	}
	for _, value := range []string{"", code[:35], code + "A", "S2I-1234567890ABCDEF1234567890ABCDEZ", "redeem-code"} {
		if _, ok := inviteHash(value); ok {
			t.Fatalf("invalid code accepted: %q", value)
		}
	}
	item := Invitation{ID: "inv_test", MaskedCode: "S2I-…CDEF"}
	list, err := json.Marshal(InvitationList{Items: []Invitation{item}})
	if err != nil || strings.Contains(string(list), code) || strings.Contains(string(list), "code_hash") || strings.Contains(string(list), `"code":`) {
		t.Fatalf("list leaked raw code/hash: %s %v", list, err)
	}
	issued, err := json.Marshal(IssuedInvitation{Invitation: item, Code: code})
	if err != nil || !strings.Contains(string(issued), `"invitation":{`) || !strings.Contains(string(issued), `"code":"`+code+`"`) {
		t.Fatalf("one-time issuance contract: %s %v", issued, err)
	}
}

func TestInvitationEmailAndPagination(t *testing.T) {
	got, err := normalizeInviteEmail("  Alice+Beta@Example.COM  ")
	if err != nil || got != "alice+beta@example.com" {
		t.Fatalf("normalize email: %q %v", got, err)
	}
	for _, value := range []string{"Alice <alice@example.com>", "invalid", "a@example.com,b@example.com", "a\nb@example.com"} {
		if _, err := normalizeInviteEmail(value); !errors.Is(err, ErrInviteInput) {
			t.Fatalf("invalid email accepted: %q %v", value, err)
		}
	}
	if maskInvitationEmail("alice@example.com") != "a***@example.com" || maskInvitationEmail("invalid") != "***" {
		t.Fatal("email masking exposed local part")
	}
	if p, size := invitationPage(-1, -1); p != 1 || size != 20 {
		t.Fatalf("default pagination: %d %d", p, size)
	}
	if p, size := invitationPage(1<<30, 1<<30); p != 100000 || size != 100 {
		t.Fatalf("bounded pagination: %d %d", p, size)
	}
}
