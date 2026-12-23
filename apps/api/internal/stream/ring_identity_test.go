package stream

import (
	"encoding/json"
	"testing"
	"time"
)

func TestRingIdentityIsAuthoritativeAcrossRestarts(t *testing.T) {
	first, second := NewLogRing(), NewLogRing()
	raw := []byte(`{"seq":999,"ringId":"upstream","payload":"hello"}`)
	a := first.Append(raw, time.Now(), "mihomo")
	b := second.Append(raw, time.Now(), "mihomo")
	if a.RingID == b.RingID || b.Seq != 1 {
		t.Fatal("restarted log ring did not get an independent cursor")
	}
	var wire struct {
		RingID string `json:"ringId"`
		Seq    uint64 `json:"seq"`
	}
	if err := json.Unmarshal(MarshalEnrichedLogFrame(b), &wire); err != nil || wire.RingID != b.RingID || wire.Seq != 1 {
		t.Fatalf("live cursor %+v: %v", wire, err)
	}
	second.Clear()
	c := second.Append(raw, time.Now(), "mihomo")
	if c.RingID != b.RingID || c.Seq != 2 || len(second.Snapshot(1, 10)) != 1 {
		t.Fatal("clear must preserve sequence and identity")
	}
}
