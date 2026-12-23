// Package geoip provides an embedded, zero-allocation IP-to-country lookup database
// (built from @ip-location-db/geo-whois-asn-country, NRO RIR statistics CC-BY-4.0)
// and a non-blocking connection metadata enricher.
package geoip

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io"
	"net/netip"
	"sort"
	"sync"
)

//go:embed data/country.bin.gz
var embeddedCountryGZ []byte

const (
	magicHeader = "HGEO"
	dbVersion   = 1
	// MaxUncompressedBytes bounds decoded HGEO payloads to guard against zip bombs.
	MaxUncompressedBytes = 32 << 20
)

// DBStats summarizes loaded country and IP range counts for an HGEO database.
type DBStats struct {
	Countries  int `json:"countries"`
	IPv4Ranges int `json:"ipv4Ranges"`
	IPv6Ranges int `json:"ipv6Ranges"`
}

// DB holds sorted, merged IPv4 and IPv6 country boundary tables in flat pointer-free slices.
// Gap entries use country code 0; valid countries map to code-1.
type DB struct {
	countries []string
	v4Count   int
	v6Count   int
	v4L1      [65537]uint32
	v4Start   []uint32
	v4CC      []uint8
	v4CCWide  []uint16
	v6Start   []uint64
	v6CC      []uint8
	v6CCWide  []uint16
}

var (
	defaultOnce  sync.Once
	defaultDB    *DB
	defaultErr   error
	metaOnce     sync.Once
	embeddedSize int64
	embeddedSHA  string
)

// Stats returns the number of countries and IPv4/IPv6 ranges in the database.
func (d *DB) Stats() DBStats {
	if d == nil {
		return DBStats{}
	}
	return DBStats{
		Countries:  len(d.countries),
		IPv4Ranges: d.v4Count,
		IPv6Ranges: d.v6Count,
	}
}

// EmbeddedMeta returns the byte length and SHA-256 hex digest of the embedded gzipped HGEO database
// without copying the embedded payload onto the heap.
func EmbeddedMeta() (sizeBytes int64, sha256Hex string) {
	metaOnce.Do(func() {
		embeddedSize = int64(len(embeddedCountryGZ))
		embeddedSHA = SHA256Hex(embeddedCountryGZ)
	})
	return embeddedSize, embeddedSHA
}

// EmbeddedBytes returns a copy of the embedded gzipped HGEO database bytes.
func EmbeddedBytes() []byte {
	return append([]byte(nil), embeddedCountryGZ...)
}

// SHA256Hex returns the lowercase hex-encoded SHA-256 digest of raw.
func SHA256Hex(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// DefaultDB returns the singleton embedded GeoIP database, loading it once on first use.
func DefaultDB() (*DB, error) {
	defaultOnce.Do(func() {
		defaultDB, defaultErr = LoadGzip(embeddedCountryGZ)
	})
	return defaultDB, defaultErr
}

type countingReader struct {
	r   io.Reader
	n   int64
	max int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	if c.n > c.max {
		return n, errDBTooLarge
	}
	return n, err
}

var errDBTooLarge = errors.New("geoip: database exceeds maximum size")

// LoadGzip decodes a gzipped HGEO binary database directly into compact boundary tables
// without buffering the full uncompressed payload in memory.
func LoadGzip(gz []byte) (*DB, error) {
	zr, err := gzip.NewReader(bytes.NewReader(gz))
	if err != nil {
		return nil, err
	}
	defer func() { _ = zr.Close() }()
	cr := &countingReader{r: zr, max: MaxUncompressedBytes}
	br := bufio.NewReaderSize(cr, 16<<10)
	return loadReader(br, MaxUncompressedBytes)
}

// LoadAuto decodes either a gzipped or uncompressed HGEO binary database and returns the
// decoded DB paired with canonical gzip-compressed bytes.
func LoadAuto(data []byte) (*DB, []byte, error) {
	if len(data) >= 2 && data[0] == 0x1f && data[1] == 0x8b {
		db, err := LoadGzip(data)
		if err != nil {
			return nil, nil, err
		}
		return db, append([]byte(nil), data...), nil
	}
	db, err := LoadBytes(data)
	if err != nil {
		return nil, nil, err
	}
	var compressed bytes.Buffer
	zw, err := gzip.NewWriterLevel(&compressed, gzip.BestCompression)
	if err != nil {
		return nil, nil, err
	}
	if _, err := zw.Write(data); err != nil {
		return nil, nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, nil, err
	}
	return db, compressed.Bytes(), nil
}

// LoadBytes decodes an uncompressed HGEO binary database into compact boundary tables.
func LoadBytes(raw []byte) (*DB, error) {
	if len(raw) > MaxUncompressedBytes {
		return nil, errDBTooLarge
	}
	return loadReader(bufio.NewReaderSize(bytes.NewReader(raw), 16<<10), MaxUncompressedBytes)
}

func readUvarintStrict(br *bufio.Reader) (uint64, error) {
	v, err := binary.ReadUvarint(br)
	if err != nil {
		if errors.Is(err, errDBTooLarge) {
			return 0, errDBTooLarge
		}
		return 0, err
	}
	return v, nil
}

func loadReader(br *bufio.Reader, maxPayload uint64) (*DB, error) {
	var header [7]byte
	if _, err := io.ReadFull(br, header[:]); err != nil {
		if errors.Is(err, errDBTooLarge) {
			return nil, errDBTooLarge
		}
		return nil, errors.New("geoip: invalid database header")
	}
	if string(header[:4]) != magicHeader {
		return nil, errors.New("geoip: invalid database header")
	}
	if header[4] != dbVersion {
		return nil, errors.New("geoip: unsupported database version")
	}
	numCC := int(binary.LittleEndian.Uint16(header[5:7]))
	ccRaw := make([]byte, numCC*2)
	if numCC > 0 {
		if _, err := io.ReadFull(br, ccRaw); err != nil {
			if errors.Is(err, errDBTooLarge) {
				return nil, errDBTooLarge
			}
			return nil, errors.New("geoip: truncated country table")
		}
	}
	countries := make([]string, numCC)
	for i := range numCC {
		c0, c1 := ccRaw[i*2], ccRaw[i*2+1]
		if c0 < 'A' || c0 > 'Z' || c1 < 'A' || c1 > 'Z' {
			return nil, errors.New("geoip: invalid country code")
		}
		countries[i] = string(ccRaw[i*2 : i*2+2])
	}
	compactCC := numCC <= 255
	maxCount := uint64(2_000_000)
	if limit := maxPayload / 3; limit < maxCount {
		maxCount = limit
	}

	v4Count, err := readUvarintStrict(br)
	if err != nil {
		if errors.Is(err, errDBTooLarge) {
			return nil, errDBTooLarge
		}
		return nil, errors.New("geoip: invalid v4 count")
	}
	if v4Count > maxCount {
		return nil, errors.New("geoip: invalid v4 count")
	}
	v4Cap := int(min(v4Count, 65536))
	if maxPayload >= MaxUncompressedBytes && v4Count > 0 {
		v4Cap = int(min(v4Count+v4Count/4+16, 1_200_000))
	}
	v4Start := make([]uint32, 0, v4Cap)
	var v4CC []uint8
	var v4CCWide []uint16
	if compactCC {
		v4CC = make([]uint8, 0, v4Cap)
	} else {
		v4CCWide = make([]uint16, 0, v4Cap)
	}
	var prevNext4 uint64
	var lastCC4 uint16
	var havePrev4 bool
	appendV4 := func(start uint32, code uint16) {
		v4Start = append(v4Start, start)
		if compactCC {
			v4CC = append(v4CC, uint8(code)) // #nosec G115 -- numCC <= 255 guarantees code <= 255.
		} else {
			v4CCWide = append(v4CCWide, code)
		}
	}
	for range v4Count {
		delta, err := readUvarintStrict(br)
		if err != nil {
			if errors.Is(err, errDBTooLarge) {
				return nil, errDBTooLarge
			}
			return nil, errors.New("geoip: invalid v4 start delta")
		}
		length, err := readUvarintStrict(br)
		if err != nil {
			if errors.Is(err, errDBTooLarge) {
				return nil, errDBTooLarge
			}
			return nil, errors.New("geoip: invalid v4 length")
		}
		ccIdx, err := readUvarintStrict(br)
		if err != nil {
			if errors.Is(err, errDBTooLarge) {
				return nil, errDBTooLarge
			}
			return nil, errors.New("geoip: invalid v4 country index")
		}
		if ccIdx >= uint64(len(countries)) {
			return nil, errors.New("geoip: invalid v4 country index")
		}
		if prevNext4 > 0xffffffff || delta > 0xffffffff-prevNext4 {
			return nil, errors.New("geoip: v4 start overflow")
		}
		start := prevNext4 + delta
		if length > 0xffffffff-start {
			return nil, errors.New("geoip: v4 range overflow")
		}
		end := start + length
		code := uint16(ccIdx + 1) // #nosec G115 -- checked against uint16 country table above.
		if !havePrev4 {
			appendV4(uint32(start), code) // #nosec G115 -- start <= 0xffffffff.
		} else if delta > 0 {
			appendV4(uint32(prevNext4), 0) // #nosec G115 -- prevNext4 <= start <= 0xffffffff.
			appendV4(uint32(start), code)  // #nosec G115 -- start <= 0xffffffff.
		} else if code != lastCC4 {
			appendV4(uint32(start), code) // #nosec G115 -- start <= 0xffffffff.
		}
		lastCC4 = code
		prevNext4 = end + 1
		havePrev4 = true
	}
	if havePrev4 && prevNext4 <= 0xffffffff {
		appendV4(uint32(prevNext4), 0) // #nosec G115 -- bounded by <= 0xffffffff.
	}

	v6Count, err := readUvarintStrict(br)
	if err != nil {
		if errors.Is(err, errDBTooLarge) {
			return nil, errDBTooLarge
		}
		return nil, errors.New("geoip: invalid v6 count")
	}
	if v6Count > maxCount {
		return nil, errors.New("geoip: invalid v6 count")
	}
	v6Cap := int(min(v6Count, 65536))
	if maxPayload >= MaxUncompressedBytes && v6Count > 0 {
		v6Cap = int(min(v6Count+v6Count/4+16, 512_000))
	}
	v6Start := make([]uint64, 0, v6Cap)
	var v6CC []uint8
	var v6CCWide []uint16
	if compactCC {
		v6CC = make([]uint8, 0, v6Cap)
	} else {
		v6CCWide = make([]uint16, 0, v6Cap)
	}
	var prevNext6 uint64
	var lastCC6 uint16
	var havePrev6 bool
	appendV6 := func(start uint64, code uint16) {
		v6Start = append(v6Start, start)
		if compactCC {
			v6CC = append(v6CC, uint8(code)) // #nosec G115 -- numCC <= 255 guarantees code <= 255.
		} else {
			v6CCWide = append(v6CCWide, code)
		}
	}
	for i := range v6Count {
		delta, err := readUvarintStrict(br)
		if err != nil {
			if errors.Is(err, errDBTooLarge) {
				return nil, errDBTooLarge
			}
			return nil, errors.New("geoip: invalid v6 start delta")
		}
		length, err := readUvarintStrict(br)
		if err != nil {
			if errors.Is(err, errDBTooLarge) {
				return nil, errDBTooLarge
			}
			return nil, errors.New("geoip: invalid v6 length")
		}
		ccIdx, err := readUvarintStrict(br)
		if err != nil {
			if errors.Is(err, errDBTooLarge) {
				return nil, errDBTooLarge
			}
			return nil, errors.New("geoip: invalid v6 country index")
		}
		if ccIdx >= uint64(len(countries)) {
			return nil, errors.New("geoip: invalid v6 country index")
		}
		if delta > ^uint64(0)-prevNext6 {
			return nil, errors.New("geoip: v6 start overflow")
		}
		start := prevNext6 + delta
		if havePrev6 && start < prevNext6 {
			return nil, errors.New("geoip: non-monotonic v6 range")
		}
		if length > ^uint64(0)-start {
			return nil, errors.New("geoip: v6 range overflow")
		}
		end := start + length
		if end == ^uint64(0) && i+1 < v6Count {
			return nil, errors.New("geoip: v6 range overflow")
		}
		code := uint16(ccIdx + 1) // #nosec G115 -- checked against uint16 country table above.
		if !havePrev6 {
			appendV6(start, code)
		} else if delta > 0 {
			appendV6(prevNext6, 0)
			appendV6(start, code)
		} else if code != lastCC6 {
			appendV6(start, code)
		}
		lastCC6 = code
		prevNext6 = end + 1
		havePrev6 = true
	}
	if havePrev6 && prevNext6 != 0 {
		appendV6(prevNext6, 0)
	}
	if _, err := br.ReadByte(); !errors.Is(err, io.EOF) {
		if errors.Is(err, errDBTooLarge) {
			return nil, errDBTooLarge
		}
		return nil, errors.New("geoip: trailing payload bytes")
	}

	db := &DB{
		countries: countries,
		v4Count:   int(v4Count), // #nosec G115 -- bounded by maxCount <= 2_000_000.
		v6Count:   int(v6Count), // #nosec G115 -- bounded by maxCount <= 2_000_000.
		v4Start:   v4Start,
		v4CC:      v4CC,
		v4CCWide:  v4CCWide,
		v6Start:   v6Start,
		v6CC:      v6CC,
		v6CCWide:  v6CCWide,
	}
	// Build L1 /16 prefix index so IPv4 binary search narrows to ~1-16 entries.
	pos := 0
	n4 := len(v4Start)
	for p := range 65536 {
		prefix := uint32(p) << 16
		for pos < n4 && v4Start[pos] < prefix {
			pos++
		}
		db.v4L1[p] = uint32(pos) // #nosec G115 -- n4 <= 2_000_000.
	}
	db.v4L1[65536] = uint32(n4) // #nosec G115 -- n4 <= 2_000_000.
	return db, nil
}

// IsPublicUnicast normalizes addr (unmapping IPv4-in-IPv6) and checks whether it is a
// routable public unicast IP, explicitly rejecting bogon, CGNAT, Fake-IP, and TEST-NET blocks.
func IsPublicUnicast(addr netip.Addr) (netip.Addr, bool) {
	if !addr.IsValid() {
		return netip.Addr{}, false
	}
	addr = addr.Unmap()
	if addr.IsLoopback() ||
		addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() ||
		addr.IsMulticast() ||
		addr.IsUnspecified() ||
		addr.IsInterfaceLocalMulticast() {
		return netip.Addr{}, false
	}
	if addr.Is4() {
		b := addr.As4()
		ip := uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
		switch {
		case ip&0xff000000 == 0x00000000: // 0.0.0.0/8
			return netip.Addr{}, false
		case ip&0xffc00000 == 0x64400000: // 100.64.0.0/10 CGNAT
			return netip.Addr{}, false
		case ip&0xffffff00 == 0xc0000000: // 192.0.0.0/24
			return netip.Addr{}, false
		case ip&0xffffff00 == 0xc0000200: // 192.0.2.0/24 TEST-NET-1
			return netip.Addr{}, false
		case ip&0xfffe0000 == 0xc6120000: // 198.18.0.0/15 Fake-IP / Benchmarking
			return netip.Addr{}, false
		case ip&0xffffff00 == 0xc6336400: // 198.51.100.0/24 TEST-NET-2
			return netip.Addr{}, false
		case ip&0xffffff00 == 0xcb007100: // 203.0.113.0/24 TEST-NET-3
			return netip.Addr{}, false
		case ip >= 0xe0000000: // 224.0.0.0/4 + 240.0.0.0/4
			return netip.Addr{}, false
		}
		return addr, true
	}
	if addr.Is6() {
		b := addr.As16()
		hi := binary.BigEndian.Uint64(b[:8])
		// Global unicast 2000::/3, excluding 2001:db8::/32 documentation prefix
		if hi < 0x2000000000000000 || hi > 0x3fffffffffffffff {
			return netip.Addr{}, false
		}
		if hi >= 0x20010db800000000 && hi <= 0x20010db8ffffffff {
			return netip.Addr{}, false
		}
		return addr, true
	}
	return netip.Addr{}, false
}

// IsLANSource reports whether addr is a genuine local-network/CGNAT client address
// (RFC 1918, CGNAT 100.64/10, link-local, or IPv6 ULA), explicitly excluding loopback,
// RFC 5737 TEST-NET, Fake-IP, and public addresses.
func IsLANSource(addr netip.Addr) bool {
	if !addr.IsValid() {
		return false
	}
	addr = addr.Unmap()
	if addr.IsLoopback() || addr.IsMulticast() || addr.IsUnspecified() {
		return false
	}
	if addr.IsPrivate() || addr.IsLinkLocalUnicast() {
		return true
	}
	if addr.Is4() {
		b := addr.As4()
		ip := uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
		return ip&0xffc00000 == 0x64400000 // 100.64.0.0/10 CGNAT
	}
	return false
}

// Lookup returns the uppercase ISO 3166-1 alpha-2 country code for addr, or "" if unknown/non-public.
func (d *DB) Lookup(addr netip.Addr) string {
	if d == nil {
		return ""
	}
	norm, ok := IsPublicUnicast(addr)
	if !ok {
		return ""
	}
	if norm.Is4() {
		b := norm.As4()
		ip := uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
		starts := d.v4Start
		top := ip >> 16
		lo := int(d.v4L1[top])
		if lo > 0 {
			lo--
		}
		hi := int(d.v4L1[top+1])
		sub := starts[lo:hi]
		idx := lo + sort.Search(len(sub), func(i int) bool { return sub[i] > ip }) - 1
		if idx < 0 {
			return ""
		}
		var code uint16
		if d.v4CC != nil {
			code = uint16(d.v4CC[idx])
		} else {
			code = d.v4CCWide[idx]
		}
		if code == 0 {
			return ""
		}
		return d.countries[code-1]
	}
	b := norm.As16()
	ip6 := binary.BigEndian.Uint64(b[:8])
	starts := d.v6Start
	idx := sort.Search(len(starts), func(i int) bool { return starts[i] > ip6 }) - 1
	if idx < 0 {
		return ""
	}
	var code uint16
	if d.v6CC != nil {
		code = uint16(d.v6CC[idx])
	} else {
		code = d.v6CCWide[idx]
	}
	if code == 0 {
		return ""
	}
	return d.countries[code-1]
}
