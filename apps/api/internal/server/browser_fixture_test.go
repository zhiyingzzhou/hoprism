//go:build browserfixture

package server

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"sync/atomic"
	"testing"
)

func TestBrowserSubscriptionFixture(test *testing.T) {
	listen := os.Getenv("HOPRISM_BROWSER_FIXTURE_LISTEN")
	if listen == "" {
		test.Skip("started by the browser subscription test only")
	}
	host, _, err := net.SplitHostPort(listen)
	if err != nil || host != "127.0.0.1" {
		test.Fatal("test fixture requires a loopback listener")
	}
	var hits atomic.Int32
	source := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		hits.Add(1)
		if request.TLS == nil || request.TLS.ServerName != fixtureDomain {
			http.Error(writer, "invalid identity", 400)
			return
		}
		if request.URL.Path == "/refused" {
			http.Error(writer, "PRIVATE-FIXTURE", http.StatusForbidden)
			return
		}
		writer.Header().Set("Content-Disposition", `attachment; filename="Fixture.yaml"`)
		_, _ = io.WriteString(writer, "proxies: [{name: 'TLS Fixture', type: direct}]\nrules: ['MATCH,DIRECT']\n")
	}))
	defer source.Close()
	dashboard, err := openApp()
	if err != nil {
		test.Fatal(err)
	}
	defer dashboard.close()
	dashboard.sourceNetwork = subscriptionNetwork(test, source)
	fixtureLookup := dashboard.sourceNetwork.Lookup
	dashboard.sourceNetwork.Lookup = func(ctx context.Context, family, host string) ([]netip.Addr, error) {
		if host == "127.0.0.1" {
			return []netip.Addr{netip.MustParseAddr(host)}, nil
		}
		return fixtureLookup(ctx, family, host)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /fixture/source-requests", func(writer http.ResponseWriter, _ *http.Request) { send(writer, 200, hits.Load()) })
	mux.Handle("/", dashboard.Routes())
	test.Fatal(http.ListenAndServe(listen, mux))
}
