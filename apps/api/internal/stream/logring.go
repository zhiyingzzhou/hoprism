package stream

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	MaxLogReplayLimit           = 5000
	DefaultLogMainMaxEntries    = 5000
	DefaultLogMainMaxBytes      = 2 << 20
	DefaultLogVerboseMaxEntries = 1000
	DefaultLogVerboseMaxBytes   = 512 << 10
	MaxBufferedLogFrameBytes    = 2 << 20
	ReplayChunkSize             = 500

	logTimestampFormat = "2006-01-02T15:04:05.000Z"
)

// LogRecord captures a single upstream log frame with server-assigned sequence and timestamp.
type LogRecord struct {
	RingID       string
	Seq          uint64
	Time         string
	Raw          []byte
	Encoded      []byte
	hasSeqKey    bool
	hasRingKey   bool
	hasTimeKey   bool
	hasValidTime bool
}

// ParsedLogMeta captures pre-parsed metadata for an upstream log frame so parsing can happen outside locks.
type ParsedLogMeta struct {
	isVerbose    bool
	hasSeqKey    bool
	hasRingKey   bool
	hasTimeKey   bool
	hasValidTime bool
}

// ParseLogFrameMeta parses log level and seq/time presence from a raw log frame.
func ParseLogFrameMeta(raw []byte, kind string) ParsedLogMeta {
	if fast, ok := ParseLogFrameMetaFast(raw, kind); ok {
		return fast
	}
	var meta struct {
		Ring json.RawMessage `json:"ringId"`
		Type string          `json:"type"`
		Time json.RawMessage `json:"time"`
		Seq  json.RawMessage `json:"seq"`
		Data struct {
			Level string `json:"level"`
		} `json:"data"`
	}
	_ = json.Unmarshal(raw, &meta)

	level := meta.Type
	if kind == "dae" {
		level = meta.Data.Level
	}
	trimmedTime := bytes.TrimSpace(meta.Time)
	hasTimeKey := len(trimmedTime) > 0
	hasValidTime := hasTimeKey && !bytes.Equal(trimmedTime, []byte("null")) && !bytes.Equal(trimmedTime, []byte(`""`))
	hasSeqKey := len(bytes.TrimSpace(meta.Seq)) > 0

	return ParsedLogMeta{
		isVerbose:    strings.EqualFold(level, "debug") || strings.EqualFold(level, "trace"),
		hasSeqKey:    hasSeqKey,
		hasRingKey:   len(meta.Ring) > 0,
		hasTimeKey:   hasTimeKey,
		hasValidTime: hasValidTime,
	}
}

// logSlot is completely pointer-free so the Go GC never scans retained log entries.
type logSlot struct {
	seq    uint64
	offset uint32
	length uint32
}

type ringBucket struct {
	slots    []logSlot
	slab     []byte
	slabHead int
	slabTail int
	slabUsed int
	head     int
	count    int
	bytes    int
	maxCount int
	maxBytes int
}

func newRingBucket(maxCount, maxBytes int) ringBucket {
	return ringBucket{
		maxCount: maxCount,
		maxBytes: maxBytes,
	}
}

func (b *ringBucket) popFront() {
	if b.count == 0 {
		return
	}
	evicted := b.slots[b.head]
	b.bytes -= int(evicted.length)
	b.slabUsed -= int(evicted.length)
	b.slabHead = int(evicted.offset) + int(evicted.length)
	if len(b.slab) > 0 && b.slabHead >= len(b.slab) {
		b.slabHead = 0
	}
	b.head = (b.head + 1) % len(b.slots)
	b.count--
	if b.count == 0 {
		b.slabHead = 0
		b.slabTail = 0
		b.slabUsed = 0
	}
}

func (b *ringBucket) ensureSlab() {
	if b.slab == nil && b.maxBytes > 0 {
		b.slab = make([]byte, b.maxBytes)
	}
}

func (b *ringBucket) pushEncoded(seq uint64, encoded []byte) {
	maxFrame := MaxBufferedLogFrameBytes
	if b.maxBytes > 0 && b.maxBytes < maxFrame {
		maxFrame = b.maxBytes
	}
	n := len(encoded)
	if b.maxCount <= 0 || n > maxFrame {
		return
	}
	b.ensureSlab()
	if b.count == len(b.slots) {
		if len(b.slots) < b.maxCount {
			nextCap := len(b.slots) * 2
			if nextCap < 64 {
				nextCap = 64
			}
			if nextCap > b.maxCount {
				nextCap = b.maxCount
			}
			grown := make([]logSlot, nextCap)
			for i := 0; i < b.count; i++ {
				grown[i] = b.slots[(b.head+i)%len(b.slots)]
			}
			b.slots = grown
			b.head = 0
		} else {
			b.popFront()
		}
	}
	for b.count >= b.maxCount || (b.maxBytes > 0 && b.bytes+n > b.maxBytes) {
		b.popFront()
	}
	// Find contiguous space in slab; wrap to 0 if tail doesn't fit.
	capSlab := len(b.slab)
	for b.count > 0 {
		if b.slabTail >= b.slabHead {
			if capSlab-b.slabTail >= n {
				break
			}
			if b.slabHead >= n {
				b.slabTail = 0
				break
			}
		} else if b.slabHead-b.slabTail >= n {
			break
		}
		b.popFront()
	}
	if b.count == 0 {
		b.slabHead = 0
		b.slabTail = 0
	}
	off := b.slabTail
	copy(b.slab[off:off+n], encoded)
	b.slabTail = off + n
	b.slabUsed += n
	tail := (b.head + b.count) % len(b.slots)
	b.slots[tail] = logSlot{
		seq:    seq,
		offset: uint32(off), // #nosec G115 -- bounded by maxBytes (<= 2 MiB).
		length: uint32(n),   // #nosec G115 -- bounded by MaxBufferedLogFrameBytes (<= 2 MiB).
	}
	b.count++
	b.bytes += n
}

func (b *ringBucket) clear() {
	b.head = 0
	b.count = 0
	b.bytes = 0
	b.slabHead = 0
	b.slabTail = 0
	b.slabUsed = 0
}

func (b *ringBucket) at(i int) LogRecord {
	return b.recordAt(i, "")
}

func (b *ringBucket) seqAt(i int) uint64 {
	return b.slots[(b.head+i)%len(b.slots)].seq
}

func (b *ringBucket) recordAt(i int, ringID string) LogRecord {
	slot := b.slots[(b.head+i)%len(b.slots)]
	encoded := make([]byte, slot.length)
	copy(encoded, b.slab[slot.offset:slot.offset+slot.length])
	return LogRecord{
		RingID:  ringID,
		Seq:     slot.seq,
		Encoded: encoded,
	}
}

// LogRing maintains bounded main and verbose log buffers with monotonic sequence numbers.
type LogRing struct {
	id      string
	mu      sync.Mutex
	nextSeq uint64
	main    ringBucket
	verbose ringBucket
}

// NewLogRing creates a dual-tier bounded log ring buffer.
func NewLogRing() *LogRing {
	return &LogRing{
		id:      rand.Text(),
		main:    newRingBucket(DefaultLogMainMaxEntries, DefaultLogMainMaxBytes),
		verbose: newRingBucket(DefaultLogVerboseMaxEntries, DefaultLogVerboseMaxBytes),
	}
}

// Append assigns a monotonic sequence and timestamp to raw and retains it in the appropriate tier.
func (r *LogRing) Append(raw []byte, now time.Time, kind string) LogRecord {
	return r.AppendPreparsed(ParseLogFrameMeta(raw, kind), append([]byte(nil), raw...), now.UTC().Format(logTimestampFormat))
}

// AppendPreparsed assigns a monotonic sequence using already-parsed metadata and timestamp.
func (r *LogRing) AppendPreparsed(meta ParsedLogMeta, rawCopy []byte, ts string) LogRecord {
	r.mu.Lock()
	r.nextSeq++
	seq := r.nextSeq
	rec := LogRecord{
		Seq:    seq,
		RingID: r.id, hasRingKey: meta.hasRingKey,
		Time:         ts,
		Raw:          rawCopy,
		hasSeqKey:    meta.hasSeqKey,
		hasTimeKey:   meta.hasTimeKey,
		hasValidTime: meta.hasValidTime,
	}
	rec.Encoded = marshalEnrichedLogFrame(rec)
	rec.Raw = nil
	if meta.isVerbose {
		r.verbose.pushEncoded(seq, rec.Encoded)
	} else {
		r.main.pushEncoded(seq, rec.Encoded)
	}
	r.mu.Unlock()
	return rec
}

// Snapshot returns retained records with Seq > since in ascending sequence order, capped to the newest limit entries.
func (r *LogRing) Snapshot(since uint64, limit int) []LogRecord {
	if r == nil {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	total := r.main.count + r.verbose.count
	if total == 0 {
		return nil
	}
	mi := sort.Search(r.main.count, func(i int) bool { return r.main.seqAt(i) > since })
	vi := sort.Search(r.verbose.count, func(i int) bool { return r.verbose.seqAt(i) > since })
	remaining := (r.main.count - mi) + (r.verbose.count - vi)
	if remaining == 0 {
		return nil
	}
	skip := 0
	if limit > 0 && remaining > limit {
		skip = remaining - limit
	}
	capSize := remaining - skip
	out := make([]LogRecord, 0, capSize)
	for mi < r.main.count && vi < r.verbose.count {
		mSeq := r.main.seqAt(mi)
		vSeq := r.verbose.seqAt(vi)
		takeMain := mSeq < vSeq
		if takeMain {
			if skip > 0 {
				skip--
				mi++
				continue
			}
			out = append(out, r.main.recordAt(mi, r.id))
			mi++
		} else {
			if skip > 0 {
				skip--
				vi++
				continue
			}
			out = append(out, r.verbose.recordAt(vi, r.id))
			vi++
		}
	}
	for mi < r.main.count {
		if skip > 0 {
			skip--
			mi++
			continue
		}
		out = append(out, r.main.recordAt(mi, r.id))
		mi++
	}
	for vi < r.verbose.count {
		if skip > 0 {
			skip--
			vi++
			continue
		}
		out = append(out, r.verbose.recordAt(vi, r.id))
		vi++
	}
	return out
}

// Clear discards all buffered entries while preserving the monotonic sequence counter.
func (r *LogRing) Clear() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.main.clear()
	r.verbose.clear()
	r.mu.Unlock()
}

// MarshalEnrichedLogFrame returns the enriched JSON frame with authoritative server seq and time.
func MarshalEnrichedLogFrame(rec LogRecord) []byte {
	if len(rec.Encoded) > 0 {
		return rec.Encoded
	}
	return marshalEnrichedLogFrame(rec)
}

func marshalEnrichedLogFrame(rec LogRecord) []byte {
	trimmed := bytes.TrimSpace(rec.Raw)
	if len(trimmed) < 2 || trimmed[0] != '{' || trimmed[len(trimmed)-1] != '}' {
		return rec.Raw
	}
	needSeq := rec.Seq != 0
	needTime := rec.Time != "" && !rec.hasValidTime
	if !needSeq && !needTime {
		return trimmed
	}
	if rec.hasRingKey || (needSeq && rec.hasSeqKey) || (needTime && rec.hasTimeKey) {
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(trimmed, &obj); err == nil && obj != nil {
			if rec.RingID != "" {
				obj["ringId"] = json.RawMessage(strconv.Quote(rec.RingID))
			}
			if needSeq {
				obj["seq"] = json.RawMessage(strconv.AppendUint(nil, rec.Seq, 10))
			}
			if needTime {
				obj["time"] = json.RawMessage(strconv.Quote(rec.Time))
			}
			if encoded, err := json.Marshal(obj); err == nil {
				return encoded
			}
		}
	}
	inner := bytes.TrimSpace(trimmed[1 : len(trimmed)-1])
	var buf bytes.Buffer
	buf.Grow(len(trimmed) + 48)
	buf.WriteByte('{')
	wrote := false
	if needSeq {
		buf.WriteString(`"seq":`)
		var numBuf [20]byte
		buf.Write(strconv.AppendUint(numBuf[:0], rec.Seq, 10))
		wrote = true
	}
	if needTime {
		if wrote {
			buf.WriteByte(',')
		}
		buf.WriteString(`"time":`)
		buf.WriteString(strconv.Quote(rec.Time))
		wrote = true
	}
	if rec.RingID != "" {
		if wrote {
			buf.WriteByte(',')
		}
		buf.WriteString(`"ringId":`)
		buf.WriteString(strconv.Quote(rec.RingID))
		wrote = true
	}
	if len(inner) > 0 {
		if wrote {
			buf.WriteByte(',')
		}
		buf.Write(inner)
	}
	buf.WriteByte('}')
	return buf.Bytes()
}

// MarshalReplayBatch encodes a chunk of buffered log records as a single replay WebSocket frame.
func MarshalReplayBatch(records []LogRecord) []byte {
	totalBytes := 32
	for _, rec := range records {
		totalBytes += len(MarshalEnrichedLogFrame(rec)) + 1
	}
	var buf bytes.Buffer
	buf.Grow(totalBytes)
	buf.WriteString(`{"replay":true,"entries":[`)
	for i, rec := range records {
		if i > 0 {
			buf.WriteByte(',')
		}
		buf.Write(MarshalEnrichedLogFrame(rec))
	}
	buf.WriteString(`]}`)
	return buf.Bytes()
}
