//go:build embedweb

package webui

import (
	"io"
	"testing"
)

func TestEmbeddedFSRequiresAssets(t *testing.T) {
	fs := EmbeddedFS()
	if fs == nil {
		t.Fatal("EmbeddedFS() returned nil with -tags embedweb; expected populated dist assets")
	}
	for _, name := range []string{"index.html", "sw.js"} {
		f, err := fs.Open(name)
		if err != nil {
			t.Fatalf("embedded FS missing %s: %v", name, err)
		}
		data, readErr := io.ReadAll(f)
		_ = f.Close()
		if readErr != nil {
			t.Fatalf("failed reading embedded %s: %v", name, readErr)
		}
		if len(data) == 0 {
			t.Fatalf("embedded %s is empty", name)
		}
	}
}
