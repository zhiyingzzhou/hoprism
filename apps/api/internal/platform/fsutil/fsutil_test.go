package fsutil

import (
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestAtomicReplacementKeepsOpenReaderConsistent(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "state")
	if err := WriteAtomic(target, []byte("before"), 0o700, 0o600); err != nil {
		t.Fatal(err)
	}
	original, err := os.Open(target)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = original.Close() }()
	if err = ReplaceAtomic(target, []byte("after"), 0o700, 0o600); err != nil {
		t.Fatal(err)
	}
	if old, readErr := io.ReadAll(original); readErr != nil || string(old) != "before" {
		t.Fatalf("open reader: %q %v", old, readErr)
	}
	if current, readErr := os.ReadFile(target); readErr != nil || string(current) != "after" {
		t.Fatalf("current file: %q %v", current, readErr)
	}
	if err = os.Mkdir(filepath.Join(dir, "folder"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err = ReplaceAtomic(filepath.Join(dir, "folder"), nil, 0o700, 0o600); err == nil {
		t.Fatal("replaced directory")
	}
	if entries, readErr := os.ReadDir(dir); readErr != nil || len(entries) != 2 {
		t.Fatalf("staging file left behind: %v %v", entries, readErr)
	}
}
