package stream

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestLogRingDualTierIsolation(t *testing.T) {
	ring := NewLogRing()
	base := time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC)

	ring.Append([]byte(`{"type":"info","payload":"startup ok"}`), base, "mihomo")
	ring.Append([]byte(`{"type":"warning","payload":"dns slow"}`), base.Add(time.Second), "mihomo")

	// Flood verbose tier beyond its 1000-entry capacity.
	for i := 0; i < 2000; i++ {
		raw := fmt.Sprintf(`{"type":"debug","payload":"debug-%d"}`, i)
		ring.Append([]byte(raw), base.Add(time.Duration(i+2)*time.Millisecond), "mihomo")
	}

	ring.Append([]byte(`{"type":"error","payload":"upstream failed"}`), base.Add(10*time.Second), "mihomo")

	snap := ring.Snapshot(0, 0)
	if len(snap) != 1003 {
		t.Fatalf("expected 3 main + 1000 verbose = 1003 entries, got %d", len(snap))
	}
	if !strings.Contains(string(snap[0].Encoded), "startup ok") || snap[0].Seq != 1 {
		t.Fatalf("expected startup info entry preserved at seq 1, got seq=%d encoded=%s", snap[0].Seq, snap[0].Encoded)
	}
	if !strings.Contains(string(snap[1].Encoded), "dns slow") || snap[1].Seq != 2 {
		t.Fatalf("expected warning entry preserved at seq 2, got seq=%d encoded=%s", snap[1].Seq, snap[1].Encoded)
	}
	// Verify ascending monotonic sequence order across merged tiers.
	for i := 1; i < len(snap); i++ {
		if snap[i].Seq <= snap[i-1].Seq {
			t.Fatalf("snapshot not strictly ascending at %d: %d <= %d", i, snap[i].Seq, snap[i-1].Seq)
		}
	}
	last := snap[len(snap)-1]
	if !strings.Contains(string(last.Encoded), "upstream failed") || last.Seq != 2003 {
		t.Fatalf("expected error entry at tail seq 2003, got seq=%d encoded=%s", last.Seq, last.Encoded)
	}
}

func TestLogRingDaeVerboseAndSnapshotCursor(t *testing.T) {
	ring := NewLogRing()
	base := time.Date(2026, 12, 11, 1, 2, 3, 0, time.UTC)

	ring.Append([]byte(`{"event":"log","id":"1","data":{"level":"info","message":"dae info"}}`), base, "dae")
	ring.Append([]byte(`{"event":"log","id":"2","data":{"level":"trace","message":"dae trace"}}`), base, "dae")
	ring.Append([]byte(`{"event":"log","id":"3","data":{"level":"error","message":"dae error"}}`), base, "dae")

	since1 := ring.Snapshot(1, 0)
	if len(since1) != 2 || since1[0].Seq != 2 || since1[1].Seq != 3 {
		t.Fatalf("unexpected since=1 snapshot: %+v", since1)
	}

	limited := ring.Snapshot(0, 2)
	if len(limited) != 2 || limited[0].Seq != 2 || limited[1].Seq != 3 {
		t.Fatalf("unexpected limit=2 snapshot: %+v", limited)
	}

	ring.Clear()
	if got := ring.Snapshot(0, 0); len(got) != 0 {
		t.Fatalf("expected empty snapshot after Clear, got %d", len(got))
	}
	afterClear := ring.Append([]byte(`{"type":"info","payload":"after clear"}`), base, "mihomo")
	if afterClear.Seq != 4 {
		t.Fatalf("expected monotonic seq 4 after Clear, got %d", afterClear.Seq)
	}
}

func TestLogRingByteBudgetAndOversizeFrame(t *testing.T) {
	ring := NewLogRing()
	now := time.Now().UTC()

	// 900KB single frame must be retained intact (large-log.spec.mjs compatibility).
	big := fmt.Sprintf(`{"type":"info","payload":%q}`, strings.Repeat("x", 900<<10))
	recBig := ring.Append([]byte(big), now, "mihomo")
	if recBig.Seq != 1 {
		t.Fatalf("expected seq 1, got %d", recBig.Seq)
	}
	if snap := ring.Snapshot(0, 0); len(snap) != 1 || len(snap[0].Encoded) < len(big) {
		t.Fatalf("expected 900KB frame retained intact, got len=%d", len(snap))
	}

	// Push more 900KB frames to exceed DefaultLogMainMaxBytes (2 MiB) and confirm byte eviction.
	for i := 0; i < 8; i++ {
		ring.Append([]byte(big), now, "mihomo")
	}
	if ring.main.bytes > DefaultLogMainMaxBytes {
		t.Fatalf("main ring exceeded byte budget: %d > %d", ring.main.bytes, DefaultLogMainMaxBytes)
	}
	if ring.main.count < 1 {
		t.Fatalf("expected at least 1 frame retained")
	}

	// Frame larger than MaxBufferedLogFrameBytes (2 MiB) is skipped from storage but gets a Seq for live delivery.
	tooBig := fmt.Sprintf(`{"type":"info","payload":%q}`, strings.Repeat("y", MaxBufferedLogFrameBytes+1024))
	beforeCount := ring.main.count
	recTooBig := ring.Append([]byte(tooBig), now, "mihomo")
	if recTooBig.Seq != 10 {
		t.Fatalf("expected seq 10 for oversize frame, got %d", recTooBig.Seq)
	}
	if ring.main.count != beforeCount {
		t.Fatalf("oversize frame should not enter ring buffer")
	}
}

func TestMarshalEnrichedLogFrameAndReplayBatch(t *testing.T) {
	ring := NewLogRing()
	ts := time.Date(2026, 12, 11, 8, 30, 45, 123000000, time.UTC)

	r1 := ring.Append([]byte(`{"type":"info","payload":"hello"}`), ts, "mihomo")
	r2 := ring.Append([]byte(`{"type":"info","time":"2026-12-11T08:30:46.000Z","payload":"has time"}`), ts, "mihomo")
	r3 := ring.Append([]byte(`{}`), ts, "mihomo")
	r4 := ring.Append([]byte(`"plain-string"`), ts, "mihomo")

	f1 := MarshalEnrichedLogFrame(r1)
	var m1 map[string]any
	if err := json.Unmarshal(f1, &m1); err != nil {
		t.Fatalf("invalid enriched JSON f1: %v (%s)", err, f1)
	}
	if m1["seq"] != float64(1) || m1["time"] != "2026-12-11T08:30:45.123Z" || m1["payload"] != "hello" {
		t.Fatalf("unexpected enriched f1: %#v", m1)
	}

	f2 := MarshalEnrichedLogFrame(r2)
	var m2 map[string]any
	if err := json.Unmarshal(f2, &m2); err != nil {
		t.Fatalf("invalid enriched JSON f2: %v (%s)", err, f2)
	}
	if m2["seq"] != float64(2) || m2["time"] != "2026-12-11T08:30:46.000Z" {
		t.Fatalf("existing time should be preserved in f2: %#v", m2)
	}

	f3 := MarshalEnrichedLogFrame(r3)
	var m3 map[string]any
	if err := json.Unmarshal(f3, &m3); err != nil {
		t.Fatalf("invalid enriched JSON f3: %v (%s)", err, f3)
	}
	if m3["seq"] != float64(3) || m3["time"] != "2026-12-11T08:30:45.123Z" {
		t.Fatalf("unexpected enriched empty object f3: %#v", m3)
	}

	if f4 := MarshalEnrichedLogFrame(r4); !bytes.Equal(f4, []byte(`"plain-string"`)) {
		t.Fatalf("non-object frame altered: %s", f4)
	}

	batch := MarshalReplayBatch([]LogRecord{r1, r2})
	var envelope struct {
		Replay  bool              `json:"replay"`
		Entries []json.RawMessage `json:"entries"`
	}
	if err := json.Unmarshal(batch, &envelope); err != nil {
		t.Fatalf("invalid replay batch JSON: %v (%s)", err, batch)
	}
	if !envelope.Replay || len(envelope.Entries) != 2 {
		t.Fatalf("unexpected replay batch envelope: %+v", envelope)
	}
}

func TestLogRingOverridesUpstreamSeqAndEnforcesVerboseTierCap(t *testing.T) {
	ring := NewLogRing()
	base := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)

	// Upstream frames with arbitrary seq or empty/null time must emit authoritative server seq/time.
	inputs := []string{
		`{"type":"info","seq":1000000,"payload":"UPSTREAM-SEQ-1000000"}`,
		`{"type":"info","seq":10,"time":"","payload":"UPSTREAM-SEQ-10"}`,
		`{"type":"info","seq":"abc","time":null,"payload":"UPSTREAM-SEQ-STR"}`,
		`{"type":"info","payload":"UPSTREAM-SEQ-OMITTED"}`,
	}
	for i, raw := range inputs {
		rec := ring.Append([]byte(raw), base.Add(time.Duration(i)*time.Second), "mihomo")
		if rec.Seq != uint64(i+1) {
			t.Fatalf("expected server seq %d, got %d", i+1, rec.Seq)
		}
		wire := MarshalEnrichedLogFrame(rec)
		var decoded struct {
			Seq     uint64 `json:"seq"`
			Time    string `json:"time"`
			Payload string `json:"payload"`
		}
		if err := json.Unmarshal(wire, &decoded); err != nil {
			t.Fatalf("invalid wire JSON %s: %v", wire, err)
		}
		if decoded.Seq != uint64(i+1) {
			t.Fatalf("expected wire seq %d, got %d (%s)", i+1, decoded.Seq, wire)
		}
		if decoded.Time == "" {
			t.Fatalf("expected non-empty server time in %s", wire)
		}
	}

	since1 := ring.Snapshot(1, 0)
	if len(since1) != 3 || since1[0].Seq != 2 || since1[1].Seq != 3 || since1[2].Seq != 4 {
		t.Fatalf("expected monotonic snapshot [2,3,4], got %+v", since1)
	}

	// Verbose tier rejects debug frames exceeding its 512 KiB cap while retaining earlier entries.
	ring.Append([]byte(`{"type":"debug","payload":"normal-debug-kept"}`), base, "mihomo")
	oversizeDebug := fmt.Sprintf(`{"type":"debug","payload":%q}`, strings.Repeat("d", DefaultLogVerboseMaxBytes+500))
	recLarge := ring.Append([]byte(oversizeDebug), base, "mihomo")
	if recLarge.Seq != 6 {
		t.Fatalf("expected live seq 6 for oversized debug frame, got %d", recLarge.Seq)
	}
	if ring.verbose.bytes > DefaultLogVerboseMaxBytes {
		t.Fatalf("verbose ring exceeded byte cap: %d > %d", ring.verbose.bytes, DefaultLogVerboseMaxBytes)
	}
	if ring.verbose.count != 1 {
		t.Fatalf("expected earlier normal debug entry to remain in verbose ring, got count=%d", ring.verbose.count)
	}
	if got := ring.verbose.at(0); !strings.Contains(string(got.Encoded), "normal-debug-kept") {
		t.Fatalf("expected normal-debug-kept in verbose ring, got %s", got.Encoded)
	}
}
