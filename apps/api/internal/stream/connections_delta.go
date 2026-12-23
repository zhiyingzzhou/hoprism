package stream

import (
	"bytes"
	"encoding/json"
	"strconv"
)

type trackedConn struct {
	id       string
	enriched []byte // enriched connection JSON bytes (with initial upload/download)
	up       uint64
	down     uint64
	gen      uint64
	geoGen   uint64
	pending  bool
}

type connCounterUpdate struct {
	id   string
	up   uint64
	down uint64
}

type connTracker struct {
	slots     map[string]*trackedConn
	order     []*trackedConn
	gen       uint64
	geoGen    uint64
	uploadTot uint64
	downTot   uint64
	isNull    bool
	hasState  bool
}

func newConnTracker() *connTracker {
	return &connTracker{
		slots: make(map[string]*trackedConn, 64),
	}
}

func (t *connTracker) reset() {
	clear(t.slots)
	t.order = t.order[:0]
	t.hasState = false
	t.isNull = false
}

// buildDelta processes a raw controller connections frame, updates the tracker state,
// and returns (deltaFrame, seedSnapshotNeeded, ok).
// It keeps a zero-alloc fast path on steady-state unchanged connections using m[string(idBytes)].
func (t *connTracker) process(
	seq uint64,
	geoGen uint64,
	raw []byte,
	enrich func(item []byte) (enriched []byte, pending bool),
) (deltaFrame []byte, fullFrame []byte, needFull bool, ok bool) {
	vStart, vEnd, found, hasEsc := findTopLevelJSONField(raw, "connections")
	if !found || hasEsc {
		return nil, raw, true, false
	}
	upTot, hasUp := scanTopLevelUint(raw, "uploadTotal")
	downTot, hasDown := scanTopLevelUint(raw, "downloadTotal")
	if !hasUp {
		upTot = t.uploadTot
	}
	if !hasDown {
		downTot = t.downTot
	}

	connsRaw := bytes.TrimSpace(raw[vStart:vEnd])
	if bytes.Equal(connsRaw, []byte("null")) {
		t.reset()
		t.hasState = true
		t.isNull = true
		t.uploadTot = upTot
		t.downTot = downTot
		var buf bytes.Buffer
		buf.Grow(96)
		buf.WriteString(`{"delta":true,"seq":`)
		var nb [20]byte
		buf.Write(strconv.AppendUint(nb[:0], seq, 10))
		buf.WriteString(`,"uploadTotal":`)
		buf.Write(strconv.AppendUint(nb[:0], upTot, 10))
		buf.WriteString(`,"downloadTotal":`)
		buf.Write(strconv.AppendUint(nb[:0], downTot, 10))
		buf.WriteString(`,"connections":null}`)
		return buf.Bytes(), raw, false, true
	}

	items, splitOK := splitJSONArray(connsRaw)
	if !splitOK {
		return nil, raw, true, false
	}

	t.gen++
	gen := t.gen
	t.isNull = false
	t.uploadTot = upTot
	t.downTot = downTot
	geoChanged := t.hasState && t.geoGen != geoGen
	t.geoGen = geoGen

	var added [][]byte
	var updated []connCounterUpdate
	nextOrder := make([]*trackedConn, 0, len(items))

	for _, item := range items {
		idBytes, idEsc, idOK := scanConnIDBytes(item)
		if !idOK || idEsc || len(idBytes) == 0 {
			return nil, raw, true, false
		}
		up, _ := scanTopLevelUint(item, "upload")
		down, _ := scanTopLevelUint(item, "download")

		slot, exists := t.slots[string(idBytes)]
		if exists {
			slot.gen = gen
			if slot.pending || geoChanged {
				enriched := item
				pending := false
				if enrich != nil {
					enriched, pending = enrich(item)
				}
				if !bytes.Equal(enriched, slot.enriched) {
					slot.enriched = append([]byte(nil), enriched...)
					slot.up = up
					slot.down = down
					slot.pending = pending
					added = append(added, slot.enriched)
					nextOrder = append(nextOrder, slot)
					continue
				}
				slot.pending = pending
			}
			if slot.up != up || slot.down != down {
				slot.up = up
				slot.down = down
				updated = append(updated, connCounterUpdate{id: slot.id, up: up, down: down})
			}
			nextOrder = append(nextOrder, slot)
			continue
		}

		// New connection: enrich once and register in tracker.
		idStr := string(idBytes)
		enriched := item
		pending := false
		if enrich != nil {
			enriched, pending = enrich(item)
		}
		copied := make([]byte, len(enriched))
		copy(copied, enriched)
		slot = &trackedConn{
			id:       idStr,
			enriched: copied,
			up:       up,
			down:     down,
			gen:      gen,
			geoGen:   geoGen,
			pending:  pending,
		}
		t.slots[idStr] = slot
		added = append(added, copied)
		nextOrder = append(nextOrder, slot)
	}

	var removed []string
	for _, old := range t.order {
		if old.gen != gen {
			removed = append(removed, old.id)
			delete(t.slots, old.id)
		}
	}
	t.order = nextOrder
	wasInitialized := t.hasState
	t.hasState = true

	// Build compact delta frame.
	var nb [20]byte
	est := 96
	for _, b := range added {
		est += len(b) + 1
	}
	est += len(updated) * 64
	est += len(removed) * 40
	var buf bytes.Buffer
	buf.Grow(est)
	buf.WriteString(`{"delta":true,"seq":`)
	buf.Write(strconv.AppendUint(nb[:0], seq, 10))
	buf.WriteString(`,"uploadTotal":`)
	buf.Write(strconv.AppendUint(nb[:0], upTot, 10))
	buf.WriteString(`,"downloadTotal":`)
	buf.Write(strconv.AppendUint(nb[:0], downTot, 10))
	if !wasInitialized {
		buf.WriteString(`,"reset":true`)
	}
	if len(added) > 0 {
		buf.WriteString(`,"connections":[`)
		for i, b := range added {
			if i > 0 {
				buf.WriteByte(',')
			}
			buf.Write(b)
		}
		buf.WriteByte(']')
	}
	if len(updated) > 0 {
		buf.WriteString(`,"updated":[`)
		for i, u := range updated {
			if i > 0 {
				buf.WriteByte(',')
			}
			buf.WriteByte('[')
			buf.Write(strconv.AppendQuote(nil, u.id))
			buf.WriteByte(',')
			buf.Write(strconv.AppendUint(nb[:0], u.up, 10))
			buf.WriteByte(',')
			buf.Write(strconv.AppendUint(nb[:0], u.down, 10))
			buf.WriteByte(']')
		}
		buf.WriteByte(']')
	}
	if len(removed) > 0 {
		buf.WriteString(`,"removed":[`)
		for i, id := range removed {
			if i > 0 {
				buf.WriteByte(',')
			}
			buf.Write(strconv.AppendQuote(nil, id))
		}
		buf.WriteByte(']')
	}
	buf.WriteByte('}')
	return buf.Bytes(), nil, false, true
}

// buildSeedFrame serializes the current tracker snapshot as a full initial frame for a newly attached delta subscriber.
func (t *connTracker) buildSeedFrame(seq uint64) []byte {
	if !t.hasState {
		return nil
	}
	var nb [20]byte
	if t.isNull {
		var buf bytes.Buffer
		buf.Grow(96)
		buf.WriteString(`{"delta":true,"reset":true,"seq":`)
		buf.Write(strconv.AppendUint(nb[:0], seq, 10))
		buf.WriteString(`,"uploadTotal":`)
		buf.Write(strconv.AppendUint(nb[:0], t.uploadTot, 10))
		buf.WriteString(`,"downloadTotal":`)
		buf.Write(strconv.AppendUint(nb[:0], t.downTot, 10))
		buf.WriteString(`,"connections":null}`)
		return buf.Bytes()
	}
	est := 96
	for _, slot := range t.order {
		est += len(slot.enriched) + 16
	}
	var buf bytes.Buffer
	buf.Grow(est)
	buf.WriteString(`{"delta":true,"reset":true,"seq":`)
	buf.Write(strconv.AppendUint(nb[:0], seq, 10))
	buf.WriteString(`,"uploadTotal":`)
	buf.Write(strconv.AppendUint(nb[:0], t.uploadTot, 10))
	buf.WriteString(`,"downloadTotal":`)
	buf.Write(strconv.AppendUint(nb[:0], t.downTot, 10))
	buf.WriteString(`,"connections":[`)
	var scratch bytes.Buffer
	for i, slot := range t.order {
		if i > 0 {
			buf.WriteByte(',')
		}
		buf.Write(patchConnCounters(slot.enriched, slot.up, slot.down, &scratch))
	}
	buf.WriteString(`]}`)
	return buf.Bytes()
}

// patchConnCounters updates top-level upload/download integer values on a single connection JSON object
// without decoding the rest of the object.
func patchConnCounters(item []byte, up, down uint64, scratch *bytes.Buffer) []byte {
	out := item
	out = patchSingleTopUint(out, "upload", up, scratch)
	out = patchSingleTopUint(out, "download", down, scratch)
	return out
}

func patchSingleTopUint(item []byte, field string, value uint64, scratch *bytes.Buffer) []byte {
	vStart, vEnd, found, hasEsc := findTopLevelJSONField(item, field)
	if !found || hasEsc {
		return item
	}
	var nb [20]byte
	encoded := strconv.AppendUint(nb[:0], value, 10)
	if bytes.Equal(bytes.TrimSpace(item[vStart:vEnd]), encoded) {
		return item
	}
	scratch.Reset()
	scratch.Write(item[:vStart])
	scratch.Write(encoded)
	scratch.Write(item[vEnd:])
	cp := make([]byte, scratch.Len())
	copy(cp, scratch.Bytes())
	return cp
}

func scanConnIDBytes(item []byte) ([]byte, bool, bool) {
	vStart, vEnd, found, hasEsc := findTopLevelJSONField(item, "id")
	if !found || hasEsc {
		return nil, hasEsc, false
	}
	raw := bytes.TrimSpace(item[vStart:vEnd])
	if len(raw) < 2 || raw[0] != '"' || raw[len(raw)-1] != '"' {
		return nil, false, false
	}
	inner := raw[1 : len(raw)-1]
	if bytes.IndexByte(inner, '\\') >= 0 {
		return nil, true, false
	}
	return inner, false, true
}

func scanTopLevelUint(raw []byte, key string) (uint64, bool) {
	vStart, vEnd, found, hasEsc := findTopLevelJSONField(raw, key)
	if !found || hasEsc {
		return 0, false
	}
	val := bytes.TrimSpace(raw[vStart:vEnd])
	if len(val) == 0 {
		return 0, false
	}
	var n uint64
	for _, b := range val {
		if b < '0' || b > '9' {
			return 0, false
		}
		n = n*10 + uint64(b-'0')
	}
	return n, true
}

func findTopLevelJSONField(raw []byte, key string) (valStart, valEnd int, found, hasEscape bool) {
	i := skipWS(raw, 0)
	if i >= len(raw) || raw[i] != '{' {
		return 0, 0, false, false
	}
	i++
	for {
		i = skipWS(raw, i)
		if i >= len(raw) || raw[i] == '}' {
			return 0, 0, false, false
		}
		if raw[i] != '"' {
			return 0, 0, false, false
		}
		kStart := i + 1
		kEnd, esc, ok := scanStrEnd(raw, i)
		if !ok {
			return 0, 0, false, false
		}
		if esc {
			hasEscape = true
		}
		keyBytes := raw[kStart : kEnd-1]
		i = skipWS(raw, kEnd)
		if i >= len(raw) || raw[i] != ':' {
			return 0, 0, false, false
		}
		i = skipWS(raw, i+1)
		vEnd, ok := skipJSONVal(raw, i)
		if !ok {
			return 0, 0, false, false
		}
		if !esc && len(keyBytes) == len(key) && string(keyBytes) == key {
			return i, vEnd, true, hasEscape
		}
		i = skipWS(raw, vEnd)
		if i < len(raw) && raw[i] == ',' {
			i++
			continue
		}
		return 0, 0, false, hasEscape
	}
}

func splitJSONArray(arr []byte) ([][]byte, bool) {
	i := skipWS(arr, 0)
	if i >= len(arr) || arr[i] != '[' {
		return nil, false
	}
	i = skipWS(arr, i+1)
	if i < len(arr) && arr[i] == ']' {
		return nil, true
	}
	out := make([][]byte, 0, 32)
	for {
		start := i
		end, ok := skipJSONVal(arr, start)
		if !ok {
			return nil, false
		}
		out = append(out, arr[start:end])
		i = skipWS(arr, end)
		if i >= len(arr) {
			return nil, false
		}
		if arr[i] == ',' {
			i = skipWS(arr, i+1)
			continue
		}
		if arr[i] == ']' {
			return out, true
		}
		return nil, false
	}
}

func skipWS(b []byte, i int) int {
	for i < len(b) {
		switch b[i] {
		case ' ', '\t', '\n', '\r':
			i++
		default:
			return i
		}
	}
	return i
}

func scanStrEnd(b []byte, start int) (end int, esc bool, ok bool) {
	i := start + 1
	for i < len(b) {
		c := b[i]
		if c == '"' {
			return i + 1, esc, true
		}
		if c == '\\' {
			esc = true
			i += 2
			continue
		}
		if c < 0x20 {
			return 0, esc, false
		}
		i++
	}
	return 0, esc, false
}

func skipJSONVal(b []byte, start int) (int, bool) {
	if start >= len(b) {
		return 0, false
	}
	switch b[start] {
	case '"':
		end, _, ok := scanStrEnd(b, start)
		return end, ok
	case '{', '[':
		depth := 1
		i := start + 1
		for i < len(b) && depth > 0 {
			switch b[i] {
			case '"':
				end, _, ok := scanStrEnd(b, i)
				if !ok {
					return 0, false
				}
				i = end
				continue
			case '{', '[':
				depth++
			case '}', ']':
				depth--
			}
			i++
		}
		return i, depth == 0
	default:
		i := start
		for i < len(b) {
			switch b[i] {
			case ',', '}', ']', ' ', '\t', '\n', '\r':
				return i, i > start
			}
			i++
		}
		return i, i > start
	}
}

// ParseLogFrameMetaFast scans type/level/time/seq/ringId without reflection-based json.Unmarshal
// when the frame has no escaped keys.
func ParseLogFrameMetaFast(raw []byte, kind string) (ParsedLogMeta, bool) {
	if bytes.IndexByte(raw, '{') < 0 {
		return ParsedLogMeta{}, false
	}
	var meta ParsedLogMeta
	var level string
	i := skipWS(raw, 0)
	if i >= len(raw) || raw[i] != '{' {
		return meta, false
	}
	i++
	for {
		i = skipWS(raw, i)
		if i >= len(raw) {
			return meta, false
		}
		if raw[i] == '}' {
			break
		}
		if raw[i] != '"' {
			return meta, false
		}
		kStart := i + 1
		kEnd, esc, ok := scanStrEnd(raw, i)
		if !ok || esc {
			return meta, false
		}
		k := raw[kStart : kEnd-1]
		i = skipWS(raw, kEnd)
		if i >= len(raw) || raw[i] != ':' {
			return meta, false
		}
		i = skipWS(raw, i+1)
		vEnd, ok := skipJSONVal(raw, i)
		if !ok {
			return meta, false
		}
		v := raw[i:vEnd]
		switch string(k) {
		case "ringId":
			meta.hasRingKey = len(v) > 0
		case "seq":
			meta.hasSeqKey = len(v) > 0
		case "time":
			meta.hasTimeKey = len(v) > 0
			meta.hasValidTime = meta.hasTimeKey && !bytes.Equal(v, []byte("null")) && !bytes.Equal(v, []byte(`""`))
		case "type":
			if kind != "dae" && len(v) >= 2 && v[0] == '"' && v[len(v)-1] == '"' {
				if bytes.IndexByte(v[1:len(v)-1], '\\') >= 0 {
					return meta, false
				}
				level = string(v[1 : len(v)-1])
			}
		case "data":
			if kind == "dae" {
				var d struct {
					Level string `json:"level"`
				}
				if json.Unmarshal(v, &d) == nil {
					level = d.Level
				}
			}
		}
		i = skipWS(raw, vEnd)
		if i < len(raw) && raw[i] == ',' {
			i++
			continue
		}
		if i < len(raw) && raw[i] == '}' {
			break
		}
		return meta, false
	}
	meta.isVerbose = eqFoldASCII(level, "debug") || eqFoldASCII(level, "trace")
	return meta, true
}

func eqFoldASCII(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range len(a) {
		ca, cb := a[i], b[i]
		if ca >= 'A' && ca <= 'Z' {
			ca += 'a' - 'A'
		}
		if cb >= 'A' && cb <= 'Z' {
			cb += 'a' - 'A'
		}
		if ca != cb {
			return false
		}
	}
	return true
}
