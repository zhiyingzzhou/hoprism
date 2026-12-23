package stream

import (
	"bytes"
	"encoding/json"
	"fmt"
	"testing"
)

func referenceSummarizeConnectionsFrame(raw []byte) []byte {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return nil
	}
	var parsed struct {
		UploadTotal   int64             `json:"uploadTotal"`
		DownloadTotal int64             `json:"downloadTotal"`
		Connections   []json.RawMessage `json:"connections"`
	}
	if err := json.Unmarshal(trimmed, &parsed); err != nil {
		return nil
	}
	out, _ := json.Marshal(struct {
		UploadTotal     int64 `json:"uploadTotal"`
		DownloadTotal   int64 `json:"downloadTotal"`
		ConnectionCount int   `json:"connectionCount"`
	}{
		UploadTotal:     parsed.UploadTotal,
		DownloadTotal:   parsed.DownloadTotal,
		ConnectionCount: len(parsed.Connections),
	})
	return out
}

func TestSummarizeConnectionsFrameDifferential(t *testing.T) {
	cases := []struct {
		name string
		in   string
	}{
		{"normal", `{"uploadTotal":12,"downloadTotal":34,"connections":[{"id":"a","metadata":{"arr":[1,2],"txt":"a\"b}c"}},{"id":"b"}]}`},
		{"empty_array", `{"uploadTotal":0,"downloadTotal":0,"connections":[]}`},
		{"null_connections_and_missing_totals", `{"connections":null,"extra":{"nested":[1,2,3]}}`},
		{"null_totals", `{"uploadTotal":null,"downloadTotal":null,"connections":[{}]}`},
		{"missing_connections", `{"uploadTotal":5,"downloadTotal":6}`},
		{"escaped_keys", `{"upload\u0054otal":9,"downloadTotal":8,"connections":[{}]}`},
		{"case_folded_keys", `{"UploadTotal":812,"downloadtotal":900,"Connections":[{"id":"1"},{"id":"2"}]}`},
		{"exact_beats_folded_after", `{"UploadTotal":99,"uploadTotal":12,"Connections":[{},{}],"connections":[{}]}`},
		{"exact_beats_folded_before", `{"uploadTotal":12,"UploadTotal":99,"connections":[{}],"Connections":[{},{}]}`},
		{"folded_last_wins", `{"UploadTotal":10,"uploadtotal":20,"CONNECTIONS":[{}],"connections_extra":1}`},
		{"null_after_int_preserves_upload", `{"uploadTotal":23,"UploadTotal":null}`},
		{"null_after_int_preserves_download", `{"downloadTotal":77,"downloadTotal":null}`},
		{"null_replaces_int_when_followed_by_int", `{"uploadTotal":10,"uploadTotal":null,"uploadTotal":30}`},
		{"null_after_connections_clears_slice", `{"connections":[1,2],"connections":null}`},
		{"utf8_long_s_connections", `{"connectionſ":[{"id":"a"},{"id":"b"}]}`},
		{"escaped_long_s_connections", `{"connection\u017f":[{"id":"a"},{"id":"b"}]}`},
		{"utf8_kelvin_sign_folded_key", `{"uploadToKal":0,"connectionſ":[{}]}`},
		{"int64_boundaries", `{"uploadTotal":9223372036854775807,"downloadTotal":-9223372036854775808,"connections":[]}`},
		{"reject_decimal", `{"uploadTotal":1.5,"downloadTotal":2,"connections":[]}`},
		{"reject_exponent", `{"uploadTotal":1e3,"downloadTotal":2,"connections":[]}`},
		{"reject_int64_overflow", `{"uploadTotal":9223372036854775808,"downloadTotal":0,"connections":[]}`},
		{"reject_int64_underflow", `{"uploadTotal":-9223372036854775809,"downloadTotal":0,"connections":[]}`},
		{"reject_string_number", `{"uploadTotal":"123","downloadTotal":0,"connections":[]}`},
		{"reject_non_array_connections", `{"uploadTotal":1,"downloadTotal":2,"connections":{}}`},
		{"invalid_json", `{"uploadTotal":1,"connections":[{]}`},
		{"not_object_array", `[1,2,3]`},
		{"not_object_null", `null`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := summarizeConnectionsFrame([]byte(tc.in))
			want := referenceSummarizeConnectionsFrame([]byte(tc.in))
			if !bytes.Equal(got, want) {
				t.Fatalf("in=%s\n got=%s\nwant=%s", tc.in, string(got), string(want))
			}
		})
	}
}

func BenchmarkSummarizeConnectionsFrame(b *testing.B) {
	record := append([]byte(`{"id":"mock","metadata":"`), bytes.Repeat([]byte("a"), 365)...)
	record = append(record, []byte(`"}`)...)
	frame := append([]byte(`{"uploadTotal":100,"downloadTotal":200,"connections":[`), bytes.Repeat(append(record, ','), 10000)...)
	frame = append(frame[:len(frame)-1], ']', '}')
	if !json.Valid(frame) {
		b.Fatal("fixture invalid")
	}
	b.SetBytes(int64(len(frame)))
	b.ReportAllocs()
	for b.Loop() {
		if summarizeConnectionsFrame(frame) == nil {
			b.Fatal("summary missing")
		}
	}
}

func TestSummarizeConnectionsFrameAllocBudget(t *testing.T) {
	record := append([]byte(`{"id":"mock","metadata":"`), bytes.Repeat([]byte("a"), 128)...)
	record = append(record, []byte(`"}`)...)
	frame := append([]byte(`{"uploadTotal":100,"downloadTotal":200,"connections":[`), bytes.Repeat(append(record, ','), 1000)...)
	frame = append(frame[:len(frame)-1], ']', '}')

	allocs := testing.AllocsPerRun(50, func() {
		if summarizeConnectionsFrame(frame) == nil {
			t.Fatal("summary missing")
		}
	})
	if allocs > 4 {
		t.Fatalf("allocs/run = %v, want <= 4 (%s)", allocs, fmt.Sprintf("%d bytes", len(frame)))
	}
}
