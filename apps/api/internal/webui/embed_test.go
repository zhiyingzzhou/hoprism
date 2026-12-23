package webui

import "testing"

func TestEmbeddedFS(t *testing.T) {
	// Without -tags embedweb this returns nil; with -tags embedweb and populated dist/index.html it returns a non-nil FS.
	fs := EmbeddedFS()
	if fs != nil {
		f, err := fs.Open("index.html")
		if err != nil {
			t.Fatalf("embedded FS present but missing index.html: %v", err)
		}
		_ = f.Close()
	}
}
