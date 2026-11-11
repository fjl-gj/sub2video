package routing

import (
	"fmt"
	"time"

	"github.com/sbu2video/backend/internal/store"
)

type Request struct {
	ClientWorkflowID string
	SourceType       string // text | upload | asset
	DurationSec      int
	Resolution       string
	AspectRatio      string
	Now              time.Time
}

// SelectLowestCost picks an enabled route that satisfies conditions, preferring lowest cost.
func SelectLowestCost(routes []store.SupplierRoute, req Request) (*store.SupplierRoute, float64) {
	if req.Now.IsZero() {
		req.Now = time.Now()
	}
	peak := isPeak(req.Now)
	var best *store.SupplierRoute
	bestCost := 0.0
	for i := range routes {
		r := &routes[i]
		if !r.Enabled {
			continue
		}
		if req.ClientWorkflowID != "" && r.ClientWorkflowID != req.ClientWorkflowID {
			continue
		}
		if !matchConditions(r.Conditions, req) {
			continue
		}
		cost := r.CostPerSecOffpeak
		if peak {
			cost = r.CostPerSecPeak
		}
		if best == nil || cost < bestCost || (cost == bestCost && r.Priority < best.Priority) {
			best = r
			bestCost = cost
		}
	}
	return best, bestCost
}

func isPeak(t time.Time) bool {
	h := t.Hour()
	return h >= 8 && h < 24
}

func matchConditions(c store.RouteConditions, req Request) bool {
	if c.MaxDuration > 0 && req.DurationSec > c.MaxDuration {
		return false
	}
	if c.MinDuration > 0 && req.DurationSec < c.MinDuration {
		return false
	}
	if len(c.Resolutions) > 0 && req.Resolution != "" && !containsFold(c.Resolutions, req.Resolution) {
		return false
	}
	if len(c.RequireSource) > 0 && req.SourceType != "" && !containsFold(c.RequireSource, req.SourceType) {
		return false
	}
	if len(c.AspectRatios) > 0 && req.AspectRatio != "" && !containsFold(c.AspectRatios, req.AspectRatio) {
		return false
	}
	return true
}

func containsFold(list []string, want string) bool {
	for _, v := range list {
		if v == want {
			return true
		}
	}
	return false
}

// MapResolutionToUpstream converts UI resolution + aspect to AutoDL string.
// Retained for workflows whose current contract has not been verified.
func MapResolutionToUpstream(resolution, aspect string) string {
	base := "736p"
	switch resolution {
	case "480P", "720P":
		base = "480p"
	case "1080P":
		base = "1080p"
	case "768P", "736P":
		base = "736p"
	}
	switch aspect {
	case "16:9":
		return base + "横"
	case "1:1":
		return base + "(1:1)"
	default:
		return base + "竖"
	}
}

// MapWorkflowResolutionToUpstream uses the verified workflow enums while
// preserving the legacy mapping for other workflows.
func MapWorkflowResolutionToUpstream(workflow, resolution, aspect string) (string, error) {
	u30 := workflow == "minimax_h3_zm_u30"
	switch workflow {
	case "minimax_h3_lightx2v_no_pic", "minimax_h3_lightx2v", "minimax_h3_zm_u08", "minimax_h3_zm_u24", "minimax_h3_zm_u30":
	default:
		return MapResolutionToUpstream(resolution, aspect), nil
	}
	var base string
	switch resolution {
	case "480P":
		base = "480p"
	case "768P":
		base = "768p"
	case "960P":
		if !u30 {
			return "", fmt.Errorf("工作流 %s 不支持分辨率 %q", workflow, resolution)
		}
		base = "960p"
	default:
		return "", fmt.Errorf("工作流 %s 不支持分辨率 %q", workflow, resolution)
	}
	switch aspect {
	case "16:9":
		return base + "横", nil
	case "9:16":
		return base + "竖", nil
	case "1:1":
		if !u30 {
			return base + "(1:1)", nil
		}
		fallthrough
	default:
		return "", fmt.Errorf("工作流 %s 不支持画幅 %q", workflow, aspect)
	}
}
