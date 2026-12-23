package geoip

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"hoprism/internal/platform/problem"
	"io"
	"net/netip"
	"sort"
	"strings"
)

const (
	// DefaultIPv4URL is the default upstream IPv4 country CSV feed (NRO RIR data via ip-location-db).
	DefaultIPv4URL = "https://cdn.jsdelivr.net/npm/@ip-location-db/geo-whois-asn-country/geo-whois-asn-country-ipv4.csv"
	// DefaultIPv6URL is the default upstream IPv6 country CSV feed (NRO RIR data via ip-location-db).
	DefaultIPv6URL = "https://cdn.jsdelivr.net/npm/@ip-location-db/geo-whois-asn-country/geo-whois-asn-country-ipv6.csv"
	// MaxCSVBytes caps downloaded CSV payload sizes when compiling an updated GeoIP database.
	MaxCSVBytes = 32 << 20
)

type ipSpan struct {
	start uint64
	end   uint64
	ccIdx uint16
}

var excludedV4Spans = [][2]uint64{
	{0x00000000, 0x00ffffff}, // 0.0.0.0/8
	{0x0a000000, 0x0affffff}, // 10.0.0.0/8
	{0x64400000, 0x647fffff}, // 100.64.0.0/10
	{0x7f000000, 0x7fffffff}, // 127.0.0.0/8
	{0xa9fe0000, 0xa9feffff}, // 169.254.0.0/16
	{0xac100000, 0xac1fffff}, // 172.16.0.0/12
	{0xc0000000, 0xc00000ff}, // 192.0.0.0/24
	{0xc0000200, 0xc00002ff}, // 192.0.2.0/24 TEST-NET-1
	{0xc0a80000, 0xc0a8ffff}, // 192.168.0.0/16
	{0xc6120000, 0xc613ffff}, // 198.18.0.0/15 Fake-IP / Benchmarking
	{0xc6336400, 0xc63364ff}, // 198.51.100.0/24 TEST-NET-2
	{0xcb007100, 0xcb0071ff}, // 203.0.113.0/24 TEST-NET-3
	{0xe0000000, 0xffffffff}, // 224.0.0.0/3 Multicast + Reserved
}

const (
	v6MinPublicHi64 uint64 = 0x2000000000000000
	v6MaxPublicHi64 uint64 = 0x3fffffffffffffff
)

var excludedV6Spans = [][2]uint64{
	{0x20010db800000000, 0x20010db8ffffffff}, // 2001:db8::/32 Documentation
}

// CSVBuilder incrementally parses IPv4 and IPv6 country CSV feeds so callers can
// release each HTTP response stream before downloading the next feed.
type CSVBuilder struct {
	ccIndex map[string]uint16
	ccList  []string
	v4Raw   []ipSpan
	v6Raw   []ipSpan
}

// NewCSVBuilder creates an empty streaming GeoIP CSV compiler.
func NewCSVBuilder() *CSVBuilder {
	return &CSVBuilder{
		ccIndex: make(map[string]uint16, 260),
	}
}

func (b *CSVBuilder) internCountry(code string) uint16 {
	if idx, ok := b.ccIndex[code]; ok {
		return idx
	}
	idx := uint16(len(b.ccList)) // #nosec G115 -- normalized two-letter codes have at most 676 distinct values.
	b.ccIndex[code] = idx
	b.ccList = append(b.ccList, code)
	return idx
}

// AddIPv4 parses IPv4 country ranges from r.
func (b *CSVBuilder) AddIPv4(r io.Reader) error {
	if r == nil {
		return problem.NewLocalizedError("GEOIP_SOURCE_MISSING", "", "IPv4 和 IPv6 CSV 数据源不能为空", "Both IPv4 and IPv6 CSV sources are required.")
	}
	spans, err := scanCSV4(r, b.internCountry)
	if err != nil {
		return err
	}
	b.v4Raw = append(b.v4Raw, spans...)
	return nil
}

// AddIPv6 parses IPv6 country ranges from r.
func (b *CSVBuilder) AddIPv6(r io.Reader) error {
	if r == nil {
		return problem.NewLocalizedError("GEOIP_SOURCE_MISSING", "", "IPv4 和 IPv6 CSV 数据源不能为空", "Both IPv4 and IPv6 CSV sources are required.")
	}
	spans, err := scanCSV6(r, b.internCountry)
	if err != nil {
		return err
	}
	b.v6Raw = append(b.v6Raw, spans...)
	return nil
}

// Build coalesces parsed ranges and encodes the canonical HGEO binary and gzip payload.
func (b *CSVBuilder) Build() (*DB, []byte, error) {
	v4 := coalesceSpans(b.v4Raw)
	v6 := coalesceSpans(b.v6Raw)
	if len(b.ccList) == 0 || (len(v4) == 0 && len(v6) == 0) {
		return nil, nil, problem.NewLocalizedError("GEOIP_SOURCE_EMPTY", "", "未在 CSV 数据源中解析到有效国家网段", "The CSV sources contain no valid country ranges.")
	}

	var buf bytes.Buffer
	buf.Grow(8 + len(b.ccList)*2 + len(v4)*6 + len(v6)*8)
	buf.WriteString(magicHeader)
	buf.WriteByte(dbVersion)
	var lenLE [2]byte
	binary.LittleEndian.PutUint16(lenLE[:], uint16(len(b.ccList))) // #nosec G115 -- the same two-letter country table.
	buf.Write(lenLE[:])
	for _, code := range b.ccList {
		buf.WriteString(code)
	}

	var scratch [binary.MaxVarintLen64]byte
	writeUvar := func(v uint64) {
		n := binary.PutUvarint(scratch[:], v)
		buf.Write(scratch[:n])
	}

	writeUvar(uint64(len(v4)))
	var prevNext4 uint64
	for _, r := range v4 {
		writeUvar(r.start - prevNext4)
		writeUvar(r.end - r.start)
		writeUvar(uint64(r.ccIdx))
		prevNext4 = r.end + 1
	}

	writeUvar(uint64(len(v6)))
	var prevNext6 uint64
	for _, r := range v6 {
		writeUvar(r.start - prevNext6)
		writeUvar(r.end - r.start)
		writeUvar(uint64(r.ccIdx))
		prevNext6 = r.end + 1
	}

	var compressed bytes.Buffer
	zw, err := gzip.NewWriterLevel(&compressed, gzip.BestCompression)
	if err != nil {
		return nil, nil, err
	}
	if _, err := zw.Write(buf.Bytes()); err != nil {
		return nil, nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, nil, err
	}

	db, err := LoadBytes(buf.Bytes())
	if err != nil {
		return nil, nil, err
	}
	return db, compressed.Bytes(), nil
}

// BuildFromCSV compiles IPv4 and IPv6 country CSV datasets into the canonical HGEO binary
// format and returns both the decoded DB and gzip-compressed payload.
func BuildFromCSV(v4Reader, v6Reader io.Reader) (*DB, []byte, error) {
	if v4Reader == nil || v6Reader == nil {
		return nil, nil, problem.NewLocalizedError("GEOIP_SOURCE_MISSING", "", "IPv4 和 IPv6 CSV 数据源不能为空", "Both IPv4 and IPv6 CSV sources are required.")
	}
	builder := NewCSVBuilder()
	if err := builder.AddIPv4(v4Reader); err != nil {
		return nil, nil, err
	}
	if err := builder.AddIPv6(v6Reader); err != nil {
		return nil, nil, err
	}
	return builder.Build()
}

func normalizeCountryCode(raw string) (string, bool) {
	code := strings.ToUpper(strings.TrimSpace(raw))
	if len(code) != 2 || code[0] < 'A' || code[0] > 'Z' || code[1] < 'A' || code[1] > 'Z' {
		return "", false
	}
	if code == "ZZ" || code == "XX" {
		return "", false
	}
	return code, true
}

func scanCSV4(r io.Reader, getCC func(string) uint16) ([]ipSpan, error) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 64<<10), 256<<10)
	out := make([]ipSpan, 0, 1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		sStr, rest, ok := strings.Cut(line, ",")
		if !ok {
			continue
		}
		eStr, ccStr, ok := strings.Cut(rest, ",")
		if !ok {
			continue
		}
		if extra, _, hasExtra := strings.Cut(ccStr, ","); hasExtra {
			ccStr = extra
		}
		code, validCC := normalizeCountryCode(ccStr)
		if !validCC {
			continue
		}
		sAddr, err1 := netip.ParseAddr(strings.TrimSpace(sStr))
		eAddr, err2 := netip.ParseAddr(strings.TrimSpace(eStr))
		if err1 != nil || err2 != nil || !sAddr.Is4() || !eAddr.Is4() {
			continue
		}
		sBytes := sAddr.As4()
		eBytes := eAddr.As4()
		s := uint64(binary.BigEndian.Uint32(sBytes[:]))
		e := uint64(binary.BigEndian.Uint32(eBytes[:]))
		if s > e {
			continue
		}
		segs := subtractExcludedSpans(s, e, excludedV4Spans)
		if len(segs) == 0 {
			continue
		}
		ccIdx := getCC(code)
		for _, seg := range segs {
			out = append(out, ipSpan{start: seg[0], end: seg[1], ccIdx: ccIdx})
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func scanCSV6(r io.Reader, getCC func(string) uint16) ([]ipSpan, error) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 64<<10), 256<<10)
	out := make([]ipSpan, 0, 1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		sStr, rest, ok := strings.Cut(line, ",")
		if !ok {
			continue
		}
		eStr, ccStr, ok := strings.Cut(rest, ",")
		if !ok {
			continue
		}
		if extra, _, hasExtra := strings.Cut(ccStr, ","); hasExtra {
			ccStr = extra
		}
		code, validCC := normalizeCountryCode(ccStr)
		if !validCC {
			continue
		}
		sAddr, err1 := parsePlainIPv6(strings.TrimSpace(sStr))
		eAddr, err2 := parsePlainIPv6(strings.TrimSpace(eStr))
		if err1 != nil || err2 != nil || !sAddr.Is6() || !eAddr.Is6() {
			continue
		}
		sBytes := sAddr.As16()
		eBytes := eAddr.As16()
		s := binary.BigEndian.Uint64(sBytes[:8])
		e := binary.BigEndian.Uint64(eBytes[:8])
		if s > e {
			continue
		}
		if s < v6MinPublicHi64 {
			s = v6MinPublicHi64
		}
		if e > v6MaxPublicHi64 {
			e = v6MaxPublicHi64
		}
		if s > e {
			continue
		}
		segs := subtractExcludedSpans(s, e, excludedV6Spans)
		if len(segs) == 0 {
			continue
		}
		ccIdx := getCC(code)
		for _, seg := range segs {
			out = append(out, ipSpan{start: seg[0], end: seg[1], ccIdx: ccIdx})
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func parsePlainIPv6(raw string) (netip.Addr, error) {
	if i := strings.IndexByte(raw, '%'); i >= 0 {
		raw = raw[:i]
	}
	addr, err := netip.ParseAddr(raw)
	if err != nil {
		return netip.Addr{}, err
	}
	return addr, nil
}

func subtractExcludedSpans(start, end uint64, excluded [][2]uint64) [][2]uint64 {
	segments := [][2]uint64{{start, end}}
	for _, ex := range excluded {
		exStart, exEnd := ex[0], ex[1]
		var next [][2]uint64
		for _, seg := range segments {
			s, e := seg[0], seg[1]
			if e < exStart || s > exEnd {
				next = append(next, seg)
				continue
			}
			if s < exStart {
				next = append(next, [2]uint64{s, exStart - 1})
			}
			if e > exEnd {
				next = append(next, [2]uint64{exEnd + 1, e})
			}
		}
		segments = next
		if len(segments) == 0 {
			break
		}
	}
	return segments
}

func coalesceSpans(ranges []ipSpan) []ipSpan {
	sort.Slice(ranges, func(i, j int) bool {
		if ranges[i].start != ranges[j].start {
			return ranges[i].start < ranges[j].start
		}
		return ranges[i].end < ranges[j].end
	})
	out := make([]ipSpan, 0, len(ranges))
	for _, cur := range ranges {
		if cur.start > cur.end {
			continue
		}
		if len(out) == 0 {
			out = append(out, cur)
			continue
		}
		prev := &out[len(out)-1]
		if cur.start <= prev.end {
			trimmed := prev.end + 1
			if trimmed > cur.end {
				continue
			}
			if cur.ccIdx == prev.ccIdx {
				prev.end = cur.end
			} else {
				out = append(out, ipSpan{start: trimmed, end: cur.end, ccIdx: cur.ccIdx})
			}
			continue
		}
		if cur.start == prev.end+1 && cur.ccIdx == prev.ccIdx {
			prev.end = cur.end
		} else {
			out = append(out, cur)
		}
	}
	return out
}
