package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"hoprism/internal/security"
)

func BenchmarkCopyMap(b *testing.B) {
	nodes := make([]object, 1000)
	for i := range nodes {
		nodes[i] = object{
			"name":    fmt.Sprintf("node-%d", i),
			"type":    "vless",
			"server":  "example.com",
			"port":    443,
			"tls":     true,
			"udp":     true,
			"network": "ws",
			"ws-opts": object{"path": "/ws", "headers": object{"Host": "cdn.example.com"}},
		}
	}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for _, n := range nodes {
			cp := copyMap(n)
			if len(cp) == 0 {
				b.Fatal("empty")
			}
		}
	}
}

func BenchmarkPanelHandlerIndex(b *testing.B) {
	dir := b.TempDir()
	html := make([]byte, 16<<10)
	for i := range html {
		html[i] = 'a'
	}
	if err := os.WriteFile(filepath.Join(dir, "index.html"), html, 0o600); err != nil {
		b.Fatal(err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		b.Fatal(err)
	}
	defer func() { _ = root.Close() }()
	handler := PanelHandler(http.NotFoundHandler(), http.FS(root.FS()))

	req := httptest.NewRequest(http.MethodGet, "/", nil)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			b.Fatalf("status=%d", rec.Code)
		}
	}
}

func BenchmarkCipherDecrypt(b *testing.B) {
	c, err := security.NewCipher("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "")
	if err != nil {
		b.Fatal(err)
	}
	sealed, err := c.EncryptString("super-secret-controller-token-123456")
	if err != nil {
		b.Fatal(err)
	}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		plain, err := c.DecryptString(sealed)
		if err != nil || plain == "" {
			b.Fatal(err)
		}
	}
}
