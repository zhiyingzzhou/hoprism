package stream

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strconv"
	"testing"
)

func makeConnectionsSnapshot(first, count int, tick uint64) []byte {
	var buf bytes.Buffer
	buf.Grow(count*220 + 64)
	buf.WriteString(`{"uploadTotal":`)
	buf.WriteString(strconv.FormatUint(tick*24000, 10))
	buf.WriteString(`,"downloadTotal":`)
	buf.WriteString(strconv.FormatUint(tick*98000, 10))
	buf.WriteString(`,"connections":[`)
	for i := 0; i < count; i++ {
		if i > 0 {
			buf.WriteByte(',')
		}
		idx := first + i
		fmt.Fprintf(&buf,
			`{"id":"conn-%06d","upload":%d,"download":%d,"start":"2026-10-01T00:00:01Z","rule":"DomainSuffix","rulePayload":"example.test","chains":["Node-%02d","Proxy"],"metadata":{"network":"tcp","type":"HTTPS","host":"host-%05d.fixture.invalid","destinationIP":"198.51.100.%d","destinationPort":"443","sourceIP":"192.0.2.%d","sourcePort":"%d"}}`,
			idx,
			uint64(i)*3+tick*7,
			uint64(i)*11+tick*43,
			idx%16,
			idx,
			idx%250+1,
			idx%100+1,
			20000+(idx%30000),
		)
	}
	buf.WriteString(`]}`)
	return buf.Bytes()
}

type clientConnState struct {
	byID        map[string]map[string]any
	uploadTotal uint64
	downTotal   uint64
	isNull      bool
}

func (c *clientConnState) apply(t *testing.T, frame []byte) {
	t.Helper()
	var msg struct {
		Delta       bool              `json:"delta"`
		Reset       bool              `json:"reset"`
		UploadTotal uint64            `json:"uploadTotal"`
		DownTotal   uint64            `json:"downloadTotal"`
		Connections json.RawMessage   `json:"connections"`
		Updated     []json.RawMessage `json:"updated"`
		Removed     []string          `json:"removed"`
	}
	if err := json.Unmarshal(frame, &msg); err != nil {
		t.Fatalf("unmarshal delta: %v", err)
	}
	if !msg.Delta {
		t.Fatalf("expected delta=true")
	}
	c.uploadTotal = msg.UploadTotal
	c.downTotal = msg.DownTotal
	if bytes.Equal(bytes.TrimSpace(msg.Connections), []byte("null")) {
		c.byID = map[string]map[string]any{}
		c.isNull = true
		return
	}
	c.isNull = false
	if msg.Reset || c.byID == nil {
		c.byID = map[string]map[string]any{}
	}
	if len(msg.Connections) > 0 {
		var added []map[string]any
		if err := json.Unmarshal(msg.Connections, &added); err != nil {
			t.Fatalf("unmarshal added: %v", err)
		}
		for _, item := range added {
			c.byID[item["id"].(string)] = item
		}
	}
	if !msg.Reset {
		for _, rawTuple := range msg.Updated {
			var tuple []json.RawMessage
			if err := json.Unmarshal(rawTuple, &tuple); err != nil || len(tuple) != 3 {
				t.Fatalf("bad updated tuple: %s", rawTuple)
			}
			var id string
			var up, down uint64
			_ = json.Unmarshal(tuple[0], &id)
			_ = json.Unmarshal(tuple[1], &up)
			_ = json.Unmarshal(tuple[2], &down)
			if existing, ok := c.byID[id]; ok {
				existing["upload"] = float64(up)
				existing["download"] = float64(down)
			}
		}
		for _, id := range msg.Removed {
			delete(c.byID, id)
		}
	}
}

func TestConnectionsDeltaParityAndSeed(t *testing.T) {
	tr := newConnTracker()
	client := &clientConnState{}
	late := &clientConnState{}

	enrichFn := func(tick uint64) func(item []byte) ([]byte, bool) {
		return func(item []byte) ([]byte, bool) {
			if bytes.Contains(item, []byte(`"conn-000005"`)) {
				if tick < 3 {
					return item, true
				}
				return bytes.Replace(item, []byte(`"metadata":{`), []byte(`"metadata":{"destinationGeoIP":["JP"],`), 1), false
			}
			return item, false
		}
	}

	// 1. Seed 10,000 connections.
	raw1 := makeConnectionsSnapshot(0, 10000, 1)
	delta1, _, needFull, ok := tr.process(1, 1, raw1, enrichFn(1))
	if !ok || needFull {
		t.Fatalf("seed process failed: ok=%v needFull=%v", ok, needFull)
	}
	client.apply(t, delta1)
	if len(client.byID) != 10000 {
		t.Fatalf("seed count=%d, want 10000", len(client.byID))
	}

	// 2. Steady counter tick (all 10k counters advance, 0 churn).
	raw2 := makeConnectionsSnapshot(0, 10000, 2)
	delta2, _, needFull, ok := tr.process(2, 1, raw2, enrichFn(2))
	if !ok || needFull {
		t.Fatalf("steady process failed")
	}
	if len(delta2) >= len(raw2)/2 {
		t.Fatalf("expected compact delta frame, got %d bytes vs full %d bytes", len(delta2), len(raw2))
	}
	client.apply(t, delta2)
	if got := uint64(client.byID["conn-000000"]["upload"].(float64)); got != 14 {
		t.Fatalf("conn-000000 upload=%d, want 14", got)
	}

	// 3. 1% churn (shift by 100) + async GeoIP resolves for conn-000005 (Wait: keep 0..9999 first to verify geo resolve).
	raw3 := makeConnectionsSnapshot(0, 10000, 3)
	delta3, _, _, ok := tr.process(3, 1, raw3, enrichFn(3))
	if !ok {
		t.Fatalf("geo update tick failed")
	}
	client.apply(t, delta3)
	meta5 := client.byID["conn-000005"]["metadata"].(map[string]any)
	if geo, ok := meta5["destinationGeoIP"].([]any); !ok || len(geo) != 1 || geo[0] != "JP" {
		t.Fatalf("expected async GeoIP update on conn-000005, got %v", meta5)
	}

	// 4. Churn shift by 100 + late subscriber seed parity.
	raw4 := makeConnectionsSnapshot(100, 10000, 4)
	delta4, _, _, ok := tr.process(4, 1, raw4, enrichFn(4))
	if !ok {
		t.Fatalf("churn tick failed")
	}
	client.apply(t, delta4)
	seedFrame := tr.buildSeedFrame(4)
	late.apply(t, seedFrame)
	if len(client.byID) != 10000 || len(late.byID) != 10000 {
		t.Fatalf("churn count client=%d late=%d", len(client.byID), len(late.byID))
	}
	if _, exists := client.byID["conn-000050"]; exists {
		t.Fatalf("removed conn-000050 still present")
	}
	if _, exists := client.byID["conn-010050"]; !exists {
		t.Fatalf("added conn-010050 missing")
	}
	if client.byID["conn-000100"]["download"] != late.byID["conn-000100"]["download"] {
		t.Fatalf("late seed diverged from delta client")
	}

	// 5. Null drain and refill.
	deltaNull, _, _, ok := tr.process(5, 1, []byte(`{"uploadTotal":99,"downloadTotal":199,"connections":null}`), nil)
	if !ok {
		t.Fatalf("null drain failed")
	}
	client.apply(t, deltaNull)
	if !client.isNull || len(client.byID) != 0 {
		t.Fatalf("expected drained null state")
	}
	raw6 := makeConnectionsSnapshot(20000, 10000, 6)
	delta6, _, _, ok := tr.process(6, 1, raw6, nil)
	if !ok {
		t.Fatalf("refill failed")
	}
	client.apply(t, delta6)
	if len(client.byID) != 10000 || client.isNull {
		t.Fatalf("refill count=%d isNull=%v", len(client.byID), client.isNull)
	}
}

func BenchmarkConnectionsDelta10k_Steady(b *testing.B) {
	tr := newConnTracker()
	raw := makeConnectionsSnapshot(0, 10000, 1)
	_, _, _, _ = tr.process(1, 1, raw, nil)
	b.ReportAllocs()
	b.SetBytes(int64(len(raw)))
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		delta, _, _, ok := tr.process(uint64(i+2), 1, raw, nil)
		if !ok || len(delta) == 0 {
			b.Fatal("unexpected failure")
		}
	}
}

func BenchmarkConnectionsDelta10k_1PctChurn(b *testing.B) {
	tr := newConnTracker()
	frames := [][]byte{
		makeConnectionsSnapshot(0, 10000, 1),
		makeConnectionsSnapshot(100, 10000, 2),
	}
	_, _, _, _ = tr.process(1, 1, frames[0], nil)
	b.ReportAllocs()
	b.SetBytes(int64(len(frames[0])))
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		delta, _, _, ok := tr.process(uint64(i+2), 1, frames[i&1], nil)
		if !ok || len(delta) == 0 {
			b.Fatal("unexpected failure")
		}
	}
}

func BenchmarkConnectionsFull10k_Baseline(b *testing.B) {
	raw := makeConnectionsSnapshot(0, 10000, 1)
	b.ReportAllocs()
	b.SetBytes(int64(len(raw)))
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		var parsed struct {
			Connections []map[string]any `json:"connections"`
		}
		if err := json.Unmarshal(raw, &parsed); err != nil {
			b.Fatal(err)
		}
		out, err := json.Marshal(parsed)
		if err != nil || len(out) == 0 {
			b.Fatal("marshal failed")
		}
	}
}
