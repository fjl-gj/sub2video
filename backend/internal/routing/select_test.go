package routing

import "testing"

func TestSelectLowestCost(t *testing.T) {
	// smoke via compile of package helpers
	got := MapResolutionToUpstream("768P", "9:16")
	if got != "736p竖" {
		t.Fatalf("got %s", got)
	}
	got = MapResolutionToUpstream("768P", "16:9")
	if got != "736p横" {
		t.Fatalf("got %s", got)
	}
}

func TestU30ResolutionContract(t *testing.T) {
	for _, resolution := range []struct{ client, upstream string }{
		{"480P", "480p"}, {"768P", "768p"}, {"960P", "960p"},
	} {
		for _, aspect := range []struct{ client, suffix string }{
			{"16:9", "横"}, {"9:16", "竖"},
		} {
			t.Run(resolution.client+"_"+aspect.client, func(t *testing.T) {
				got, err := MapWorkflowResolutionToUpstream("minimax_h3_zm_u30", resolution.client, aspect.client)
				if err != nil || got != resolution.upstream+aspect.suffix {
					t.Fatalf("got %q err=%v", got, err)
				}
			})
		}
	}
}

func TestWorkflowResolutionMappingPreservesLegacy(t *testing.T) {
	for _, workflow := range []string{"", "unverified-workflow"} {
		for _, resolution := range []string{"480P", "768P", "1080P"} {
			for _, aspect := range []string{"16:9", "9:16", "1:1"} {
				got, err := MapWorkflowResolutionToUpstream(workflow, resolution, aspect)
				want := MapResolutionToUpstream(resolution, aspect)
				if err != nil || got != want {
					t.Fatalf("legacy mapping changed for %s/%s/%s: got=%q err=%v want=%q", workflow, resolution, aspect, got, err, want)
				}
			}
		}
	}
}

func TestVerifiedH3ResolutionContracts(t *testing.T) {
	for _, workflow := range []string{"minimax_h3_lightx2v_no_pic", "minimax_h3_lightx2v", "minimax_h3_zm_u08", "minimax_h3_zm_u24"} {
		for _, resolution := range []struct{ client, upstream string }{{"480P", "480p"}, {"768P", "768p"}} {
			for _, aspect := range []struct{ client, suffix string }{{"16:9", "横"}, {"9:16", "竖"}, {"1:1", "(1:1)"}} {
				t.Run(workflow+"/"+resolution.client+"/"+aspect.client, func(t *testing.T) {
					got, err := MapWorkflowResolutionToUpstream(workflow, resolution.client, aspect.client)
					if err != nil || got != resolution.upstream+aspect.suffix {
						t.Fatalf("got %q err=%v", got, err)
					}
				})
			}
		}
		for _, resolution := range []string{"736P", "720P", "960P", "1080P", ""} {
			if _, err := MapWorkflowResolutionToUpstream(workflow, resolution, "16:9"); err == nil {
				t.Fatalf("unsupported resolution %s/%s must fail", workflow, resolution)
			}
		}
		if _, err := MapWorkflowResolutionToUpstream(workflow, "768P", "4:3"); err == nil {
			t.Fatalf("unsupported aspect for %s must fail", workflow)
		}
	}
}
