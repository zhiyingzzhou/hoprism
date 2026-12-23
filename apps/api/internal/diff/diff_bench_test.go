package diff

import (
	"fmt"
	"strings"
	"testing"
)

func buildLargeYAML(lines int, mutateAt int) string {
	var b strings.Builder
	b.Grow(lines * 36)
	for i := 0; i < lines; i++ {
		if i == mutateAt {
			fmt.Fprintf(&b, "  - DOMAIN,changed-%05d.example.test,PROXY\n", i)
		} else {
			fmt.Fprintf(&b, "  - DOMAIN,rule-%05d.example.test,DIRECT\n", i)
		}
	}
	return b.String()
}

func TestUnifiedDiffEmptyLineConservation(t *testing.T) {
	before := "\na\n\nb\n\n"
	after := "\na\n\nc\n\nb\n\n"
	out, added, removed, truncated := Unified("old", "new", before, after, 3, 64<<10)
	if truncated {
		t.Fatal("unexpected truncation")
	}
	if added != 2 || removed != 0 {
		t.Fatalf("got +%d -%d, want +2 -0\n%s", added, removed, out)
	}
}

func BenchmarkDiffUnified30kLines(b *testing.B) {
	before := buildLargeYAML(30000, -1)
	after := buildLargeYAML(30000, 15000)
	b.ReportAllocs()
	b.SetBytes(int64(len(before) + len(after)))
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		out, added, removed, truncated := Unified("current.yaml", "candidate.yaml", before, after, 3, 256<<10)
		if truncated || added != 1 || removed != 1 || len(out) == 0 {
			b.Fatalf("unexpected diff result: added=%d removed=%d trunc=%v", added, removed, truncated)
		}
	}
}
