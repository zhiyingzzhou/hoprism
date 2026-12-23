// Package probehttp provides shared HTTP/1.1 transport, User-Agent, and worker-pool primitives for outbound probes.
package probehttp

import (
	"crypto/tls"
	"net/http"
	"net/url"
	"time"

	"hoprism/internal/coreclient"
)

// DefaultUserAgent is the browser User-Agent string shared by media unlock and exit-IP probes.
const DefaultUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"

// WorkerPool bounds concurrent outbound probe executions without blocking callers.
type WorkerPool struct {
	slots chan struct{}
}

// NewWorkerPool returns a WorkerPool allowing up to size concurrent acquisitions.
func NewWorkerPool(size int) *WorkerPool {
	return &WorkerPool{slots: make(chan struct{}, size)}
}

// TryAcquire claims a worker slot without blocking.
func (p *WorkerPool) TryAcquire() bool {
	select {
	case p.slots <- struct{}{}:
		return true
	default:
		return false
	}
}

// Release returns a previously acquired worker slot.
func (p *WorkerPool) Release() {
	<-p.slots
}

// UserAgentRoundTripper sets a default User-Agent header when the request omits one.
type UserAgentRoundTripper struct {
	Base      http.RoundTripper
	UserAgent string
}

// RoundTrip sends req with the fallback User-Agent header when none is set.
func (rt UserAgentRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Header.Get("User-Agent") == "" {
		clone := req.Clone(req.Context())
		clone.Header.Set("User-Agent", rt.UserAgent)
		return rt.Base.RoundTrip(clone)
	}
	return rt.Base.RoundTrip(req)
}

// NewHTTP1Transport builds a proxied HTTP/1.1 transport for consistent CDN and anti-bot responses.
func NewHTTP1Transport(proxyURL *url.URL, connectTimeout time.Duration) *http.Transport {
	dialer := coreclient.NewControllerDialer(connectTimeout)
	return &http.Transport{
		Proxy:               http.ProxyURL(proxyURL),
		DialContext:         dialer.DialContext,
		TLSHandshakeTimeout: connectTimeout,
		TLSNextProto:        make(map[string]func(string, *tls.Conn) http.RoundTripper),
	}
}
