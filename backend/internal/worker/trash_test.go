package worker

import (
	"os"
	"path/filepath"
	"testing"
)

func TestTrashFileRemovalStaysInsideUploadTree(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	file := filepath.Join(root, "own.png")
	foreign := filepath.Join(outside, "keep.png")
	if err := os.WriteFile(file, []byte("own"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(foreign, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{root, foreign, filepath.Join(root, "..", filepath.Base(outside), "keep.png")} {
		if err := removeTrashFile(root, path); err == nil {
			t.Fatalf("accepted unsafe path %q", path)
		}
	}
	if _, err := os.Stat(foreign); err != nil {
		t.Fatal("foreign file changed", err)
	}
	if err := removeTrashFile(root, file); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("own file remains: %v", err)
	}
	if err := removeTrashFile(root, file); err != nil {
		t.Fatal("missing file must be idempotent", err)
	}
	link := filepath.Join(root, "linked.png")
	if err := os.Symlink(foreign, link); err != nil {
		t.Log("symlink creation unavailable; direct path checks passed")
		return
	}
	if err := removeTrashFile(root, link); err == nil {
		t.Fatal("accepted symlink escaping upload root")
	}
}
