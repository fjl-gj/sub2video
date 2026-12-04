package store

import (
	"math"
	"testing"
)

func TestImagePricesAndReferencesAreExplicit(t *testing.T) {
	valid := func() ImageSettings {
		cfg := DefaultImageSettings()
		cfg.BaseURL = "https://images.example.test/v1"
		cfg.Models[0].Enabled = true
		cfg.Models[0].Prices = []ImagePrice{{Size: "1024x1024", Quality: "low", PricePerImage: 0.25}}
		return cfg
	}
	cfg := valid()
	if err := ValidateImageSettings(&cfg); err != nil {
		t.Fatal(err)
	}
	for _, price := range []float64{0, -1, 0.001, math.NaN(), math.Inf(1)} {
		cfg = valid()
		cfg.Models[0].Prices[0].PricePerImage = price
		if ValidateImageSettings(&cfg) == nil {
			t.Errorf("accepted price %v", price)
		}
	}
	for _, base := range []string{"https://user:secret@example.test/v1", "https://example.test/v1?key=secret", "http://example.test/v1"} {
		cfg = valid()
		cfg.BaseURL = base
		if ValidateImageSettings(&cfg) == nil {
			t.Errorf("accepted unsafe base URL")
		}
	}
	in := ImageParams{ModelID: "model", Size: "1024x1024", Quality: "low", Count: 1, SourceMeta: SourceMeta{Audio: &SourceRefItem{Type: "upload", ID: "aud_fixture"}}}
	if ValidateImageParams(&in) == nil {
		t.Fatal("accepted image reference audio")
	}
	in.SourceMeta = SourceMeta{Audios: []SourceRefItem{{Type: "upload", ID: "aud_fixture"}}}
	if ValidateImageParams(&in) == nil {
		t.Fatal("accepted image reference audio list")
	}
}
func TestCanvasDocumentBoundsDoNotAcceptInvalidCoordinates(t *testing.T) {
	doc := CanvasDocument{Nodes: []CanvasNode{{ID: "one", Type: "image", X: 0, Y: 0, Width: 240, Height: 160}}, Viewport: CanvasViewport{Zoom: 1}}
	if err := ValidateCanvasDocument(&doc); err != nil {
		t.Fatal(err)
	}
	doc.Nodes[0].X = math.NaN()
	if ValidateCanvasDocument(&doc) == nil {
		t.Fatal("accepted NaN position")
	}
	doc.Nodes[0].X = 0
	doc.Nodes = append(doc.Nodes, doc.Nodes[0])
	if ValidateCanvasDocument(&doc) == nil {
		t.Fatal("accepted duplicate node ID")
	}
}
