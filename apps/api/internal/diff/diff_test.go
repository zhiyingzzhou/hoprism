package diff

import (
	"strings"
	"testing"
)

func TestUnifiedDiff(t *testing.T) {
	before := "mode: rule\nproxies:\n  - name: A\nrules:\n  - MATCH,DIRECT\n"
	after := "mode: rule\nproxies:\n  - name: A\n  - name: B\nrules:\n  - DOMAIN,example.com,A\n  - MATCH,DIRECT\n"

	out, added, removed, truncated := Unified("current.yaml", "candidate.yaml", before, after, 3, 256<<10)
	if truncated {
		t.Fatal("unexpected truncation")
	}
	if added != 2 || removed != 0 {
		t.Fatalf("got +%d -%d, want +2 -0", added, removed)
	}
	if !strings.Contains(out, "+  - name: B") || !strings.Contains(out, "+  - DOMAIN,example.com,A") {
		t.Fatalf("unexpected diff output:\n%s", out)
	}

	same, a, r, _ := Unified("a", "b", before, before, 3, 1024)
	if same != "" || a != 0 || r != 0 {
		t.Fatalf("expected empty diff for identical inputs")
	}

	_, _, _, trunc := Unified("a", "b", "x\n", strings.Repeat("y\n", 100), 3, 32)
	if !trunc {
		t.Fatal("expected truncation when exceeding maxBytes")
	}
}
