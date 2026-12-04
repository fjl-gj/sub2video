package handler

import (
	"bytes"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func TestImageDeliveryRecoveryAcceptsOnlyCompleteTaskOwnedFiles(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "image-results")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewRGBA(image.Rect(0, 0, 2, 3))); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "task-1.png")
	if err := os.WriteFile(path, encoded.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	result, err := readImageDeliveryRecovery(root, "task-1")
	if err != nil || result.Path != path || result.Result.Width != 2 || result.Result.Height != 3 || result.Result.MimeType != "image/png" {
		t.Fatalf("orphan file not recoverable: %+v %v", result, err)
	}
	for _, id := range []string{"", "../task-1", `..\task-1`, "other-task"} {
		if _, err := readImageDeliveryRecovery(root, id); err == nil {
			t.Fatalf("unexpected file recovery for %q", id)
		}
	}
	// PNG config is intact, but the body is a partial disk write.
	if err := os.WriteFile(path, encoded.Bytes()[:35], 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readImageDeliveryRecovery(root, "task-1"); err == nil {
		t.Fatal("truncated file accepted for delivery")
	}
}
