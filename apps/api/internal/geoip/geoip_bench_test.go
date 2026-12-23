package geoip

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

func BenchmarkEnrichConnections(b *testing.B) {
	e := NewEnricher(&http.Client{})
	defer e.Close()
	e.mu.Lock()
	e.localCC = "CN"
	e.localExpiresAt = e.now().Add(localOriginPosTTL)
	e.mu.Unlock()

	var sb strings.Builder
	sb.WriteString(`{"downloadTotal":123456,"uploadTotal":654321,"connections":[`)
	for i := 0; i < 500; i++ {
		if i > 0 {
			sb.WriteByte(',')
		}
		fmt.Fprintf(
			&sb,
			`{"id":"conn-%d","metadata":{"network":"tcp","type":"HTTP","sourceIP":"192.168.1.%d","destinationIP":"1.1.1.%d","remoteDestination":"8.8.8.%d","sourcePort":"%d","destinationPort":"443","host":"example%d.com"},"upload":1024,"download":2048,"start":"2026-12-12T00:00:00Z","chains":["Proxy","DIRECT"],"rule":"MATCH","rulePayload":""}`,
			i,
			(i%250)+1,
			(i%250)+1,
			(i%250)+1,
			10000+i,
			i,
		)
	}
	sb.WriteString(`]}`)
	raw := []byte(sb.String())

	ep := LookupEndpoint{ID: "primary", Kind: "mihomo"}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		out := e.EnrichConnections(ep, raw)
		if len(out) == 0 {
			b.Fatal("empty output")
		}
	}
}
