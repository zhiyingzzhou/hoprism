package geoip

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"hoprism/internal/platform/netutil"
)

const (
	hostCacheMax       = 8192
	positiveTTL        = 60 * time.Minute
	negativeTTL        = 60 * time.Second
	localOriginPosTTL  = 30 * time.Minute
	localOriginNegTTL  = 2 * time.Minute
	localOriginTimeout = 7 * time.Second
	coreDNSDisableTTL  = 5 * time.Minute
	resolveTimeout     = 1500 * time.Millisecond
	workQueueSize      = 256
	workerCount        = 4
	maxDNSBodyBytes    = 64 << 10
	localEchoUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)

// LookupEndpoint identifies the upstream controller used for optional Mihomo /dns/query resolution.
type LookupEndpoint struct {
	ID     string
	Kind   string
	URL    string
	Secret string
}

type hostCacheEntry struct {
	cc        string
	expiresAt time.Time
}

type resolveJob struct {
	ep          LookupEndpoint
	host        string
	direct      bool
	inflightKey string
}

// Enricher enriches connection snapshots using an offline GeoIP DB (embedded by default,
// atomically replaceable at runtime) and a bounded, non-blocking async host DNS cache.
type Enricher struct {
	db            atomic.Pointer[DB]
	dbGen         atomic.Uint64
	lazyDefault   bool
	httpClient    *http.Client
	lookupIPs     func(ctx context.Context, host string) ([]netip.Addr, error)
	detectLocalIP func(ctx context.Context) (netip.Addr, error)
	now           func() time.Time

	mu             sync.RWMutex
	cache          map[string]hostCacheEntry
	inflight       map[string]struct{}
	dnsDisabled    map[string]time.Time
	localCC        string
	localExpiresAt time.Time
	localInflight  bool
	closed         bool

	workCh chan resolveJob
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
}

// NewEnricher constructs an Enricher backed by DefaultDB() and starts background DNS workers.
func NewEnricher(httpClient *http.Client) *Enricher {
	return NewEnricherWithOptions(httpClient, true)
}

// NewEnricherWithOptions constructs an Enricher that lazily loads DefaultDB() on first use,
// with configurable WAN IP echo detection.
func NewEnricherWithOptions(httpClient *http.Client, detectLocalIP bool) *Enricher {
	e := newEnricherWithDB(nil, httpClient)
	e.lazyDefault = true
	if detectLocalIP {
		e.detectLocalIP = defaultDetectLocalIP
	}
	return e
}

// SetLocalIPDetector overrides the direct WAN IP detector (used for testing).
func (e *Enricher) SetLocalIPDetector(fn func(ctx context.Context) (netip.Addr, error)) {
	if e == nil {
		return
	}
	e.mu.Lock()
	e.detectLocalIP = fn
	e.localCC = ""
	e.localExpiresAt = time.Time{}
	e.mu.Unlock()
}

func newEnricherWithDB(db *DB, httpClient *http.Client) *Enricher {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: resolveTimeout}
	}
	ctx, cancel := context.WithCancel(context.Background())
	e := &Enricher{
		httpClient:  httpClient,
		now:         time.Now,
		cache:       make(map[string]hostCacheEntry, 256),
		inflight:    make(map[string]struct{}, 64),
		dnsDisabled: make(map[string]time.Time, 8),
		workCh:      make(chan resolveJob, workQueueSize),
		ctx:         ctx,
		cancel:      cancel,
	}
	e.db.Store(db)
	e.lookupIPs = func(lookupCtx context.Context, host string) ([]netip.Addr, error) {
		return net.DefaultResolver.LookupNetIP(lookupCtx, "ip", host)
	}
	for range workerCount {
		e.wg.Add(1)
		go e.worker()
	}
	return e
}

// DB returns the currently active offline GeoIP database, lazily loading the embedded DB on first use.
func (e *Enricher) DB() *DB {
	if e == nil {
		return nil
	}
	if db := e.db.Load(); db != nil {
		return db
	}
	if !e.lazyDefault {
		return nil
	}
	db, err := DefaultDB()
	if err != nil || db == nil {
		return nil
	}
	e.db.CompareAndSwap(nil, db)
	return e.db.Load()
}

// DBGeneration returns a monotonic counter incremented whenever the active GeoIP database changes.
func (e *Enricher) DBGeneration() uint64 {
	if e == nil {
		return 0
	}
	return e.dbGen.Load()
}

// ReplaceDB atomically swaps the active offline GeoIP database and invalidates cached lookups.
func (e *Enricher) ReplaceDB(db *DB) {
	if e == nil || db == nil {
		return
	}
	e.mu.Lock()
	e.db.Store(db)
	e.dbGen.Add(1)
	clear(e.cache)
	e.localCC = ""
	e.localExpiresAt = time.Time{}
	e.mu.Unlock()
}

// LookupIP returns the ISO country code and whether addr is a public unicast address.
func (e *Enricher) LookupIP(addr netip.Addr) (string, bool) {
	_, public := IsPublicUnicast(addr)
	if !public {
		return "", false
	}
	db := e.DB()
	if db == nil {
		return "", true
	}
	return db.Lookup(addr), true
}

// Close stops background DNS workers and waits for them to exit.
func (e *Enricher) Close() {
	if e == nil {
		return
	}
	e.mu.Lock()
	e.closed = true
	e.mu.Unlock()
	e.cancel()
	e.wg.Wait()
}

func (e *Enricher) worker() {
	defer e.wg.Done()
	for {
		select {
		case <-e.ctx.Done():
			return
		case job := <-e.workCh:
			db := e.DB()
			cc, cacheable := e.resolveHost(job)
			e.finishHost(job.inflightKey, job.host, cc, cacheable, db)
		}
	}
}

func (e *Enricher) finishHost(inflightKey, host, cc string, cacheable bool, db *DB) {
	now := e.now()
	ttl := negativeTTL
	if cc != "" {
		ttl = positiveTTL
	}
	e.mu.Lock()
	delete(e.inflight, inflightKey)
	if e.DB() != db || (cc == "" && !cacheable) {
		e.mu.Unlock()
		return
	}
	if len(e.cache) >= hostCacheMax {
		for k, entry := range e.cache {
			if !now.Before(entry.expiresAt) {
				delete(e.cache, k)
			}
		}
		// If still full after purging expired entries, evict a small batch to bound memory.
		if len(e.cache) >= hostCacheMax {
			removed := 0
			for k := range e.cache {
				delete(e.cache, k)
				removed++
				if removed >= hostCacheMax/8 {
					break
				}
			}
		}
	}
	cacheKey := host
	if cc == "" {
		cacheKey = inflightKey
	}
	e.cache[cacheKey] = hostCacheEntry{cc: cc, expiresAt: now.Add(ttl)}
	e.mu.Unlock()
}

func (e *Enricher) lookupHostCached(host string, direct bool) (cc string, hit bool) {
	now := e.now()
	negKey := host + "\x00p"
	if direct {
		negKey = host + "\x00d"
	}
	e.mu.RLock()
	entry, ok := e.cache[host]
	if !ok || !now.Before(entry.expiresAt) {
		entry, ok = e.cache[negKey]
	}
	e.mu.RUnlock()
	if !ok || !now.Before(entry.expiresAt) {
		return "", false
	}
	return entry.cc, true
}

func (e *Enricher) enqueueHost(ep LookupEndpoint, host string, direct bool) {
	if e.ctx.Err() != nil {
		return
	}
	inflightKey := host + "\x00p"
	if direct {
		inflightKey = host + "\x00d"
	}
	now := e.now()
	e.mu.Lock()
	if entry, ok := e.cache[host]; ok && now.Before(entry.expiresAt) {
		e.mu.Unlock()
		return
	}
	if entry, ok := e.cache[inflightKey]; ok && now.Before(entry.expiresAt) {
		e.mu.Unlock()
		return
	}
	if _, busy := e.inflight[inflightKey]; busy {
		e.mu.Unlock()
		return
	}
	e.inflight[inflightKey] = struct{}{}
	e.mu.Unlock()

	select {
	case e.workCh <- resolveJob{ep: ep, host: host, direct: direct, inflightKey: inflightKey}:
	default:
		e.mu.Lock()
		delete(e.inflight, inflightKey)
		e.mu.Unlock()
	}
}

var localIPProviders = []string{
	"https://ip.3322.net",
	"https://ddns.oray.com/checkip",
	"https://myip.ipip.net",
	"https://api64.ipify.org",
	"https://get.geojs.io/v1/ip",
	"https://ifconfig.me/ip",
	"https://ip.sb",
}

var ipTokenPattern = regexp.MustCompile(`[0-9A-Fa-f:.]{3,45}`)

func extractFirstPublicIP(body []byte) (netip.Addr, bool) {
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return netip.Addr{}, false
	}
	if addr, err := netip.ParseAddr(trimmed); err == nil {
		return IsPublicUnicast(addr)
	}
	for _, token := range ipTokenPattern.FindAllString(trimmed, 16) {
		token = strings.Trim(token, ".:")
		if !strings.ContainsAny(token, ".:") {
			continue
		}
		if addr, err := netip.ParseAddr(token); err == nil {
			if norm, ok := IsPublicUnicast(addr); ok {
				return norm, true
			}
		}
	}
	return netip.Addr{}, false
}

func defaultDetectLocalIP(ctx context.Context) (netip.Addr, error) {
	dialer := &net.Dialer{Timeout: time.Second}
	transport := &http.Transport{
		Proxy:               nil,
		DialContext:         dialer.DialContext,
		TLSHandshakeTimeout: time.Second,
		DisableKeepAlives:   true,
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Transport: transport,
		Timeout:   time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	for _, endpoint := range localIPProviders {
		if ctx.Err() != nil {
			return netip.Addr{}, ctx.Err()
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", localEchoUserAgent)
		req.Header.Set("Accept", "text/plain")
		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, 512))
		_ = resp.Body.Close()
		if readErr != nil || resp.StatusCode != http.StatusOK {
			continue
		}
		if norm, ok := extractFirstPublicIP(body); ok {
			return norm, nil
		}
	}
	return netip.Addr{}, errors.New("no direct WAN IP echo succeeded")
}

func (e *Enricher) lookupLocalOriginCached() (cc string, needRefresh bool) {
	now := e.now()
	e.mu.RLock()
	detector := e.detectLocalIP
	cached := e.localCC
	expires := e.localExpiresAt
	e.mu.RUnlock()
	if now.Before(expires) {
		return cached, false
	}
	return "", detector != nil
}

func (e *Enricher) enqueueLocalOrigin() {
	if e.ctx.Err() != nil {
		return
	}
	now := e.now()
	e.mu.Lock()
	detector := e.detectLocalIP
	if e.closed || detector == nil || e.localInflight || now.Before(e.localExpiresAt) {
		e.mu.Unlock()
		return
	}
	e.localInflight = true
	e.wg.Add(1)
	e.mu.Unlock()

	go func() {
		defer e.wg.Done()
		ctx, cancel := context.WithTimeout(e.ctx, localOriginTimeout)
		addr, err := detector(ctx)
		cancel()
		var cc string
		db := e.DB()
		if err == nil && db != nil {
			cc = db.Lookup(addr)
		}
		ttl := localOriginNegTTL
		if cc != "" {
			ttl = localOriginPosTTL
		}
		doneAt := e.now()
		e.mu.Lock()
		e.localInflight = false
		if e.DB() != db {
			e.mu.Unlock()
			return
		}
		e.localCC = cc
		e.localExpiresAt = doneAt.Add(ttl)
		e.mu.Unlock()
	}()
}

func (e *Enricher) isCoreDNSDisabled(backendID string) bool {
	if backendID == "" {
		return false
	}
	now := e.now()
	e.mu.RLock()
	until, ok := e.dnsDisabled[backendID]
	e.mu.RUnlock()
	return ok && now.Before(until)
}

func (e *Enricher) markCoreDNSDisabled(backendID string) {
	if backendID == "" {
		return
	}
	now := e.now()
	e.mu.Lock()
	for id, until := range e.dnsDisabled {
		if !now.Before(until) {
			delete(e.dnsDisabled, id)
		}
	}
	e.dnsDisabled[backendID] = now.Add(coreDNSDisableTTL)
	e.mu.Unlock()
}

func (e *Enricher) resolveHost(job resolveJob) (string, bool) {
	db := e.DB()
	if db == nil {
		return "", false
	}
	attempted := false
	if job.ep.URL != "" && job.ep.Kind != "dae" && !e.isCoreDNSDisabled(job.ep.ID) {
		attempted = true
		for _, qtype := range []string{"A", "AAAA"} {
			cc, disabled := e.queryCoreDNS(job.ep, job.host, qtype)
			if cc != "" {
				return cc, true
			}
			if disabled {
				e.markCoreDNSDisabled(job.ep.ID)
				break
			}
		}
	}
	if !job.direct || e.lookupIPs == nil {
		return "", attempted
	}
	attempted = true
	ctx, cancel := context.WithTimeout(e.ctx, resolveTimeout)
	defer cancel()
	addrs, err := e.lookupIPs(ctx, job.host)
	if err != nil {
		return "", attempted
	}
	db = e.DB()
	if db == nil {
		return "", false
	}
	for _, addr := range addrs {
		if cc := db.Lookup(addr); cc != "" {
			return cc, true
		}
	}
	return "", true
}

func (e *Enricher) queryCoreDNS(ep LookupEndpoint, host, qtype string) (cc string, disabled bool) {
	ctx, cancel := context.WithTimeout(e.ctx, resolveTimeout)
	defer cancel()

	endpoint := strings.TrimRight(ep.URL, "/") + "/dns/query?name=" + url.QueryEscape(host) + "&type=" + qtype
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "", false
	}
	if ep.Secret != "" {
		req.Header.Set("Authorization", "Bearer "+ep.Secret)
	}
	resp, err := e.httpClient.Do(req)
	if err != nil {
		return "", false
	}
	defer func() { _ = resp.Body.Close() }()

	switch resp.StatusCode {
	case http.StatusNotFound, http.StatusMethodNotAllowed, http.StatusNotImplemented:
		return "", true
	case http.StatusOK:
	default:
		return "", false
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxDNSBodyBytes))
	if err != nil {
		return "", false
	}
	var payload struct {
		Status int `json:"Status"`
		Answer []struct {
			Type int    `json:"type"`
			Data string `json:"data"`
		} `json:"Answer"`
	}
	if json.Unmarshal(body, &payload) != nil || payload.Status != 0 {
		return "", false
	}
	db := e.DB()
	if db == nil {
		return "", false
	}
	for _, ans := range payload.Answer {
		if ans.Type != 1 && ans.Type != 28 {
			continue
		}
		addr, err := netip.ParseAddr(strings.TrimSpace(ans.Data))
		if err != nil {
			continue
		}
		if code := db.Lookup(addr); code != "" {
			return code, false
		}
	}
	return "", false
}

// EnrichConnections fills missing destinationGeoIP / sourceGeoIP fields in a controller
// connections snapshot without ever overwriting kernel-reported regions or blocking on DNS.
// Returns the original raw slice untouched when no connection is modified.
func (e *Enricher) EnrichConnections(ep LookupEndpoint, raw []byte) []byte {
	if e == nil || len(raw) == 0 || e.DB() == nil {
		return raw
	}
	vStart, vEnd, ok, hasEscape := findTopLevelField(raw, "connections")
	if !ok || hasEscape {
		if !hasEscape {
			return raw
		}
		return e.enrichConnectionsFallback(ep, raw)
	}
	connsRaw := bytes.TrimSpace(raw[vStart:vEnd])
	if len(connsRaw) == 0 || bytes.Equal(connsRaw, []byte("null")) || bytes.Equal(connsRaw, []byte("[]")) {
		return raw
	}
	conns, ok := splitTopLevelArray(connsRaw)
	if !ok || len(conns) == 0 {
		return raw
	}

	var localState localOriginLookup
	var scratch bytes.Buffer
	modified := false
	for i, item := range conns {
		updated, changed := e.enrichOne(ep, item, &localState, &scratch)
		if changed {
			conns[i] = updated
			modified = true
		}
	}
	if !modified {
		return raw
	}

	totalLen := len(raw) - (vEnd - vStart) + 2
	for i, item := range conns {
		totalLen += len(item)
		if i > 0 {
			totalLen++
		}
	}
	out := make([]byte, 0, totalLen)
	out = append(out, raw[:vStart]...)
	out = append(out, '[')
	for i, item := range conns {
		if i > 0 {
			out = append(out, ',')
		}
		out = append(out, item...)
	}
	out = append(out, ']')
	out = append(out, raw[vEnd:]...)
	return out
}

func (e *Enricher) enrichConnectionsFallback(ep LookupEndpoint, raw []byte) []byte {
	var root map[string]json.RawMessage
	if json.Unmarshal(raw, &root) != nil {
		return raw
	}
	connsRaw, ok := root["connections"]
	if !ok || len(connsRaw) == 0 || string(connsRaw) == "null" || string(connsRaw) == "[]" {
		return raw
	}
	var conns []json.RawMessage
	if json.Unmarshal(connsRaw, &conns) != nil || len(conns) == 0 {
		return raw
	}
	var localState localOriginLookup
	var scratch bytes.Buffer
	modified := false
	for i, item := range conns {
		updated, changed := e.enrichOne(ep, item, &localState, &scratch)
		if changed {
			conns[i] = updated
			modified = true
		}
	}
	if !modified {
		return raw
	}
	newConns, err := json.Marshal(conns)
	if err != nil {
		return raw
	}
	root["connections"] = newConns
	out, err := json.Marshal(root)
	if err != nil {
		return raw
	}
	return out
}

// EnrichSingleConnection enriches one connection JSON object and reports whether any
// asynchronous host DNS or local WAN IP lookup is still pending settlement.
func (e *Enricher) EnrichSingleConnection(ep LookupEndpoint, item []byte) ([]byte, bool) {
	if e == nil || len(item) == 0 || e.DB() == nil {
		return item, false
	}
	var localState localOriginLookup
	var scratch bytes.Buffer
	updated, _, pending := e.enrichOneTracked(ep, item, &localState, &scratch)
	return updated, pending
}

type localOriginLookup struct {
	resolved bool
	cc       string
	pending  bool
}

func (l *localOriginLookup) get(e *Enricher) string {
	if !l.resolved {
		cc, needRefresh := e.lookupLocalOriginCached()
		if needRefresh {
			l.pending = true
			e.enqueueLocalOrigin()
		}
		l.cc = cc
		l.resolved = true
	}
	return l.cc
}

type connEnvelope struct {
	Metadata json.RawMessage `json:"metadata"`
	Chains   []string        `json:"chains"`
}

type connMetaPeek struct {
	SourceIP          string          `json:"sourceIP"`
	DestinationIP     string          `json:"destinationIP"`
	RemoteDestination string          `json:"remoteDestination"`
	Host              string          `json:"host"`
	SourceGeoIP       json.RawMessage `json:"sourceGeoIP"`
	DestinationGeoIP  json.RawMessage `json:"destinationGeoIP"`
	RelayGeoIP        json.RawMessage `json:"relayGeoIP"`
	GeoIP             json.RawMessage `json:"geoip"`
}

func isDirectOrRejectChain(name string) bool {
	switch strings.ToUpper(strings.TrimSpace(name)) {
	case "", "DIRECT", "REJECT", "REJECT-DROP", "PASS":
		return true
	default:
		return false
	}
}

func (e *Enricher) enrichOne(ep LookupEndpoint, item []byte, localState *localOriginLookup, scratch *bytes.Buffer) ([]byte, bool) {
	updated, changed, _ := e.enrichOneTracked(ep, item, localState, scratch)
	return updated, changed
}

func (e *Enricher) enrichOneTracked(ep LookupEndpoint, item []byte, localState *localOriginLookup, scratch *bytes.Buffer) ([]byte, bool, bool) {
	var metaRaw []byte
	var chains []string

	mStart, mEnd, mFound, mEsc := findTopLevelField(item, "metadata")
	cStart, cEnd, cFound, cEsc := findTopLevelField(item, "chains")
	if !mFound && !mEsc {
		return item, false, false
	}
	if mEsc || cEsc {
		var env connEnvelope
		if json.Unmarshal(item, &env) != nil || len(env.Metadata) == 0 || string(env.Metadata) == "null" {
			return item, false, false
		}
		metaRaw = env.Metadata
		chains = env.Chains
	} else {
		metaRaw = bytes.TrimSpace(item[mStart:mEnd])
		if len(metaRaw) == 0 || bytes.Equal(metaRaw, []byte("null")) {
			return item, false, false
		}
		if cFound {
			cRaw := bytes.TrimSpace(item[cStart:cEnd])
			if len(cRaw) > 0 && !bytes.Equal(cRaw, []byte("null")) {
				_ = json.Unmarshal(cRaw, &chains)
			}
		}
	}

	var peek connMetaPeek
	if json.Unmarshal(metaRaw, &peek) != nil {
		return item, false, false
	}

	var dstCC string
	var pending bool
	if !hasValidGeo(peek.DestinationGeoIP) && !hasValidGeo(peek.GeoIP) {
		var dstPending bool
		dstCC, dstPending = e.resolveDestinationTracked(ep, &peek, chains)
		pending = pending || dstPending
	}

	db := e.DB()
	var srcCC string
	if !hasValidGeo(peek.SourceGeoIP) && peek.SourceIP != "" {
		if addr, err := netip.ParseAddr(strings.TrimSpace(peek.SourceIP)); err == nil {
			if cc := db.Lookup(addr); cc != "" {
				srcCC = cc
			} else if IsLANSource(addr) {
				srcCC = localState.get(e)
				if localState.pending && srcCC == "" {
					pending = true
				}
			}
		}
	}

	var relayCC string
	if len(chains) > 0 && !isDirectOrRejectChain(chains[0]) && peek.RemoteDestination != "" && !hasValidGeo(peek.RelayGeoIP) {
		if addr, err := netip.ParseAddr(strings.TrimSpace(peek.RemoteDestination)); err == nil {
			relayCC = db.Lookup(addr)
		}
	}

	if dstCC == "" && srcCC == "" && relayCC == "" {
		return item, false, pending
	}

	if !mEsc {
		if newConn, ok := patchConnGeoFast(item, mStart, mEnd, metaRaw, dstCC, srcCC, relayCC, scratch); ok {
			return newConn, true, pending
		}
	}
	updated, changed := enrichOneFallback(item, metaRaw, dstCC, srcCC, relayCC)
	return updated, changed, pending
}

func enrichOneFallback(item, metaRaw []byte, dstCC, srcCC, relayCC string) ([]byte, bool) {
	var connMap map[string]json.RawMessage
	if json.Unmarshal(item, &connMap) != nil {
		return item, false
	}
	var metaMap map[string]json.RawMessage
	if json.Unmarshal(metaRaw, &metaMap) != nil {
		return item, false
	}
	if dstCC != "" {
		metaMap["destinationGeoIP"] = json.RawMessage(`["` + dstCC + `"]`)
	}
	if srcCC != "" {
		metaMap["sourceGeoIP"] = json.RawMessage(`["` + srcCC + `"]`)
	}
	if relayCC != "" {
		metaMap["relayGeoIP"] = json.RawMessage(`["` + relayCC + `"]`)
	}
	newMeta, err := json.Marshal(metaMap)
	if err != nil {
		return item, false
	}
	connMap["metadata"] = newMeta
	newConn, err := json.Marshal(connMap)
	if err != nil {
		return item, false
	}
	return newConn, true
}

func skipJSONWhitespace(data []byte, pos int) int {
	for pos < len(data) {
		switch data[pos] {
		case ' ', '\t', '\n', '\r':
			pos++
		default:
			return pos
		}
	}
	return pos
}

func scanJSONString(data []byte, pos int) (end int, escaped bool, ok bool) {
	if pos >= len(data) || data[pos] != '"' {
		return 0, false, false
	}
	pos++
	for pos < len(data) {
		switch data[pos] {
		case '\\':
			escaped = true
			pos += 2
		case '"':
			return pos + 1, escaped, true
		default:
			pos++
		}
	}
	return 0, false, false
}

func scanJSONValue(data []byte, pos int) (end int, ok bool) {
	pos = skipJSONWhitespace(data, pos)
	if pos >= len(data) {
		return 0, false
	}
	switch data[pos] {
	case '"':
		end, _, ok = scanJSONString(data, pos)
		return end, ok
	case '{', '[':
		depth := 1
		pos++
		for pos < len(data) && depth > 0 {
			switch data[pos] {
			case '"':
				next, _, strOK := scanJSONString(data, pos)
				if !strOK {
					return 0, false
				}
				pos = next
				continue
			case '{', '[':
				depth++
			case '}', ']':
				depth--
			}
			pos++
		}
		if depth != 0 {
			return 0, false
		}
		return pos, true
	default:
		start := pos
		for pos < len(data) {
			switch data[pos] {
			case ',', '}', ']', ' ', '\t', '\n', '\r':
				return pos, pos > start
			}
			pos++
		}
		return pos, pos > start
	}
}

func findTopLevelField(data []byte, target string) (vStart, vEnd int, found, hasEscape bool) {
	pos := skipJSONWhitespace(data, 0)
	if pos >= len(data) || data[pos] != '{' {
		return 0, 0, false, false
	}
	pos = skipJSONWhitespace(data, pos+1)
	if pos < len(data) && data[pos] == '}' {
		return 0, 0, false, false
	}
	for pos < len(data) {
		keyEnd, escaped, ok := scanJSONString(data, pos)
		if !ok {
			return 0, 0, false, false
		}
		if escaped {
			return 0, 0, false, true
		}
		key := string(data[pos+1 : keyEnd-1])
		pos = skipJSONWhitespace(data, keyEnd)
		if pos >= len(data) || data[pos] != ':' {
			return 0, 0, false, false
		}
		valStart := skipJSONWhitespace(data, pos+1)
		valEnd, ok := scanJSONValue(data, valStart)
		if !ok {
			return 0, 0, false, false
		}
		if key == target {
			return valStart, valEnd, true, false
		}
		pos = skipJSONWhitespace(data, valEnd)
		if pos >= len(data) {
			return 0, 0, false, false
		}
		if data[pos] == '}' {
			return 0, 0, false, false
		}
		if data[pos] != ',' {
			return 0, 0, false, false
		}
		pos = skipJSONWhitespace(data, pos+1)
	}
	return 0, 0, false, false
}

func splitTopLevelArray(data []byte) ([][]byte, bool) {
	pos := skipJSONWhitespace(data, 0)
	if pos >= len(data) || data[pos] != '[' {
		return nil, false
	}
	pos = skipJSONWhitespace(data, pos+1)
	if pos < len(data) && data[pos] == ']' {
		return nil, true
	}
	items := make([][]byte, 0, 16)
	for pos < len(data) {
		valStart := skipJSONWhitespace(data, pos)
		valEnd, ok := scanJSONValue(data, valStart)
		if !ok {
			return nil, false
		}
		items = append(items, data[valStart:valEnd])
		pos = skipJSONWhitespace(data, valEnd)
		if pos >= len(data) {
			return nil, false
		}
		if data[pos] == ']' {
			return items, true
		}
		if data[pos] != ',' {
			return nil, false
		}
		pos = skipJSONWhitespace(data, pos+1)
	}
	return nil, false
}

func patchConnGeoFast(item []byte, mStart, mEnd int, metaRaw []byte, dstCC, srcCC, relayCC string, scratch *bytes.Buffer) ([]byte, bool) {
	if mStart < 0 || mEnd > len(item) || mStart >= mEnd {
		return nil, false
	}
	if !patchMetaIntoScratch(metaRaw, dstCC, srcCC, relayCC, scratch) {
		return nil, false
	}
	newMeta := scratch.Bytes()
	out := make([]byte, 0, len(item)-(mEnd-mStart)+len(newMeta))
	out = append(out, item[:mStart]...)
	out = append(out, newMeta...)
	out = append(out, item[mEnd:]...)
	return out, true
}

func writeGeoArrayField(buf *bytes.Buffer, key, cc string) {
	buf.WriteByte('"')
	buf.WriteString(key)
	buf.WriteString(`":["`)
	buf.WriteString(cc)
	buf.WriteString(`"]`)
}

func patchMetaIntoScratch(metaRaw []byte, dstCC, srcCC, relayCC string, scratch *bytes.Buffer) bool {
	pos := skipJSONWhitespace(metaRaw, 0)
	if pos >= len(metaRaw) || metaRaw[pos] != '{' {
		return false
	}
	openBrace := pos
	pos = skipJSONWhitespace(metaRaw, openBrace+1)

	type span struct {
		start, end int
		cc         string
	}
	var dstSpan, srcSpan, relaySpan span
	hasMembers := pos < len(metaRaw) && metaRaw[pos] != '}'
	closeBrace := -1
	if !hasMembers {
		if pos >= len(metaRaw) || metaRaw[pos] != '}' {
			return false
		}
		closeBrace = pos
	} else {
		for pos < len(metaRaw) {
			keyEnd, escaped, ok := scanJSONString(metaRaw, pos)
			if !ok || escaped {
				return false
			}
			key := string(metaRaw[pos+1 : keyEnd-1])
			pos = skipJSONWhitespace(metaRaw, keyEnd)
			if pos >= len(metaRaw) || metaRaw[pos] != ':' {
				return false
			}
			valStart := skipJSONWhitespace(metaRaw, pos+1)
			valEnd, ok := scanJSONValue(metaRaw, valStart)
			if !ok {
				return false
			}
			switch key {
			case "destinationGeoIP":
				if dstCC != "" {
					dstSpan = span{start: valStart, end: valEnd, cc: dstCC}
				}
			case "sourceGeoIP":
				if srcCC != "" {
					srcSpan = span{start: valStart, end: valEnd, cc: srcCC}
				}
			case "relayGeoIP":
				if relayCC != "" {
					relaySpan = span{start: valStart, end: valEnd, cc: relayCC}
				}
			}
			pos = skipJSONWhitespace(metaRaw, valEnd)
			if pos >= len(metaRaw) {
				return false
			}
			if metaRaw[pos] == '}' {
				closeBrace = pos
				break
			}
			if metaRaw[pos] != ',' {
				return false
			}
			pos = skipJSONWhitespace(metaRaw, pos+1)
		}
	}
	if closeBrace < 0 {
		return false
	}

	scratch.Reset()
	scratch.Grow(len(metaRaw) + 80)

	// Emit existing object bytes, replacing matched spans in source order.
	spans := [3]span{dstSpan, srcSpan, relaySpan}
	// Insertion sort 3 elements by start index (descending invalid spans stay zero).
	for i := 1; i < 3; i++ {
		for j := i; j > 0 && spans[j].start < spans[j-1].start; j-- {
			spans[j], spans[j-1] = spans[j-1], spans[j]
		}
	}
	cursor := 0
	for _, sp := range spans {
		if sp.cc == "" {
			continue
		}
		scratch.Write(metaRaw[cursor:sp.start])
		scratch.WriteString(`["`)
		scratch.WriteString(sp.cc)
		scratch.WriteString(`"]`)
		cursor = sp.end
	}
	scratch.Write(metaRaw[cursor:closeBrace])

	needComma := hasMembers
	if dstCC != "" && dstSpan.cc == "" {
		if needComma {
			scratch.WriteByte(',')
		}
		writeGeoArrayField(scratch, "destinationGeoIP", dstCC)
		needComma = true
	}
	if srcCC != "" && srcSpan.cc == "" {
		if needComma {
			scratch.WriteByte(',')
		}
		writeGeoArrayField(scratch, "sourceGeoIP", srcCC)
		needComma = true
	}
	if relayCC != "" && relaySpan.cc == "" {
		if needComma {
			scratch.WriteByte(',')
		}
		writeGeoArrayField(scratch, "relayGeoIP", relayCC)
	}
	scratch.Write(metaRaw[closeBrace:])
	return true
}

func (e *Enricher) resolveDestinationTracked(ep LookupEndpoint, peek *connMetaPeek, chains []string) (string, bool) {
	db := e.DB()
	if peek.DestinationIP != "" {
		if addr, err := netip.ParseAddr(strings.TrimSpace(peek.DestinationIP)); err == nil {
			if cc := db.Lookup(addr); cc != "" {
				return cc, false
			}
		}
	}
	direct := len(chains) > 0 && strings.EqualFold(strings.TrimSpace(chains[0]), "DIRECT")
	if direct && peek.RemoteDestination != "" {
		if addr, err := netip.ParseAddr(strings.TrimSpace(peek.RemoteDestination)); err == nil {
			if cc := db.Lookup(addr); cc != "" {
				return cc, false
			}
		}
	}
	if host, ok := normalizePublicHost(peek.Host); ok {
		if cc, hit := e.lookupHostCached(host, direct); hit {
			return cc, false
		}
		e.enqueueHost(ep, host, direct)
		return "", true
	}
	return "", false
}

func hasValidGeo(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) || bytes.Equal(trimmed, []byte("[]")) || bytes.Equal(trimmed, []byte(`""`)) {
		return false
	}
	switch trimmed[0] {
	case '"':
		var s string
		if json.Unmarshal(trimmed, &s) == nil {
			return isValidRegionCode(s)
		}
	case '[':
		var list []string
		if json.Unmarshal(trimmed, &list) == nil {
			for _, entry := range list {
				if isValidRegionCode(entry) {
					return true
				}
			}
		}
	}
	return false
}

func isValidRegionCode(code string) bool {
	code = strings.ToUpper(strings.TrimSpace(code))
	if len(code) != 2 {
		return false
	}
	if code[0] < 'A' || code[0] > 'Z' || code[1] < 'A' || code[1] > 'Z' {
		return false
	}
	return code != "ZZ" && code != "XX"
}

func normalizePublicHost(raw string) (string, bool) {
	host := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(raw), "."))
	if host == "" || len(host) > 253 {
		return "", false
	}
	if strings.ContainsAny(host, " \t\r\n/:@#") {
		return "", false
	}
	if _, err := netip.ParseAddr(host); err == nil {
		return "", false
	}
	if !strings.ContainsRune(host, '.') {
		return "", false
	}
	if netutil.IsInternalHostnameSuffix(host) {
		return "", false
	}
	return host, true
}
