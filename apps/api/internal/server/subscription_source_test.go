package server

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

const fixtureDomain = "example.com"

func subscriptionNetwork(test *testing.T, server *httptest.Server) *sourceNetwork {
	test.Helper()
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	return &sourceNetwork{Roots: roots,
		Lookup: func(_ context.Context, _, host string) ([]netip.Addr, error) {
			if host != fixtureDomain && host != "a.example.com" {
				return nil, &net.DNSError{IsNotFound: true}
			}
			return []netip.Addr{netip.MustParseAddr("198.18.1.10")}, nil
		},
		Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			if address != "198.18.1.10:443" {
				return nil, fmt.Errorf("not a pinned fixture address")
			}
			return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
		},
	}
}

func checkReason(test *testing.T, err error, reason SourceFailureReason, host string) {
	test.Helper()
	var failure *sourceError
	if !errors.As(err, &failure) || failure.Problem.Source.Reason != reason || failure.Problem.Source.Host != host {
		test.Fatalf("want %s/%s, got %v", host, reason, err)
	}
	encoded, _ := json.Marshal(failure.Problem)
	if strings.Contains(string(encoded), "PRIVATE-FIXTURE") || strings.Contains(string(encoded), "?token=") || strings.Contains(string(encoded), "/private/") {
		test.Fatal("diagnostic exposed request or upstream body")
	}
}

func TestSubscriptionTLSRedirectProviderAndRedaction(test *testing.T) {
	var hits atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		hits.Add(1)
		if request.TLS.ServerName != request.Host || request.Referer() != "" {
			test.Error("wrong TLS identity or a Referer was sent")
		}
		switch request.URL.Path {
		case "/private/jump":
			http.Redirect(writer, request, "https://a.example.com/nodes?token=PRIVATE-FIXTURE", http.StatusFound)
		case "/downgrade":
			http.Redirect(writer, request, "http://example.com/nodes", http.StatusFound)
		case "/bad-location":
			writer.Header().Set("Location", "https://example.com/%not-valid?token=PRIVATE-FIXTURE")
			writer.WriteHeader(302)
		case "/refused":
			http.Error(writer, "PRIVATE-FIXTURE", http.StatusForbidden)
		case "/overflow":
			_, _ = io.WriteString(writer, strings.Repeat("x", maxInput+1))
		case "/empty":
			writer.WriteHeader(204)
		case "/nodes":
			_, _ = io.WriteString(writer, "proxies: [{name: local, type: direct}]\n")
		default:
			_, _ = io.WriteString(writer, "rules: ['MATCH,DIRECT']\n")
		}
	}))
	defer server.Close()
	network := subscriptionNetwork(test, server)
	settings := subscriptionFetch{Network: network}
	get := func(path string) error {
		_, err := readSubscription(test.Context(), "https://example.com"+path, nil, settings)
		return err
	}
	checkReason(test, get("/private/jump?token=PRIVATE-FIXTURE"), SourceFakeIP, fixtureDomain)
	if hits.Load() != 0 {
		test.Fatal("blocked source was contacted")
	}
	settings.FakeIPHosts = []string{fixtureDomain}
	checkReason(test, get("/private/jump?token=PRIVATE-FIXTURE"), SourceFakeIP, "a.example.com")
	if hits.Load() != 1 {
		test.Fatal("redirect destination was contacted")
	}
	input := ProfileInput{Url: "https://example.com", Content: "proxy-providers:\n  lab: {type: http, url: 'https://a.example.com/nodes?token=PRIVATE-FIXTURE'}\n"}
	_, err := normalizeWith(test.Context(), input, nil, settings, Enhancements{})
	checkReason(test, err, SourceFakeIP, "a.example.com")
	settings.FakeIPHosts = append(settings.FakeIPHosts, "a.example.com")
	if cfg, err := normalizeWith(test.Context(), input, nil, settings, Enhancements{}); err != nil || len(indexNodes(cfg)) != 1 {
		test.Fatal("nested provider import", err)
	}
	if err := get("/private/jump?token=PRIVATE-FIXTURE"); err != nil {
		test.Fatal(err)
	}
	checkReason(test, get("/downgrade"), SourceRedirect, fixtureDomain)
	checkReason(test, get("/bad-location"), SourceRedirect, fixtureDomain)
	checkReason(test, get("/overflow"), SourceTooLarge, fixtureDomain)
	checkReason(test, get("/empty"), SourceContent, fixtureDomain)
	err = get("/refused?token=PRIVATE-FIXTURE")
	checkReason(test, err, SourceHTTP, fixtureDomain)
	var upstream *sourceError
	if !errors.As(err, &upstream) || ptr(upstream.Problem.Source.Status) != 403 {
		test.Fatal("lost HTTP status")
	}
	network.Roots = x509.NewCertPool()
	checkReason(test, get("/private/info?token=PRIVATE-FIXTURE"), SourceTLS, fixtureDomain)
	network.Dial = func(context.Context, string, string) (net.Conn, error) { return nil, errors.New("PRIVATE-FIXTURE") }
	checkReason(test, get("/private/info?token=PRIVATE-FIXTURE"), SourceConnect, fixtureDomain)
	network.Dial = func(context.Context, string, string) (net.Conn, error) { return nil, context.DeadlineExceeded }
	checkReason(test, get("/private/info?token=PRIVATE-FIXTURE"), SourceTimeout, fixtureDomain)
	settings.Proxy = &url.URL{Scheme: "unsupported"}
	checkReason(test, get("/private/info?token=PRIVATE-FIXTURE"), SourceProxy, fixtureDomain)
	network.Lookup = func(context.Context, string, string) ([]netip.Addr, error) {
		return nil, &net.DNSError{Name: "PRIVATE-FIXTURE"}
	}
	checkReason(test, get("/private/info?token=PRIVATE-FIXTURE"), SourceDNS, fixtureDomain)
}

func TestFakeIPGrantIsSeparatePersistentAndRevocable(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	for _, host := range []string{"*.example.com", "127.0.0.1", "example.com:443", "localhost", "198.18.0.1"} {
		requestWorkspace(test, dashboard, "PUT", "/workspace/fake-ip-hosts/"+host, nil, "", 400)
	}
	path := "/workspace/fake-ip-hosts/" + fixtureDomain
	for range 2 {
		requestWorkspace(test, dashboard, "PUT", path, nil, "", 204)
	}
	_ = dashboard.close()
	dashboard = bootWorkspace(test)
	var workspace Workspace
	if json.Unmarshal(requestWorkspace(test, dashboard, "GET", "/workspace", nil, "", 200).Body.Bytes(), &workspace) != nil || !slices.Equal(workspace.FakeIPHosts, []string{fixtureDomain}) || len(workspace.TrustedSourceHosts) != 0 {
		test.Fatal("wrong persisted policy")
	}
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(writer, "rules: ['MATCH,DIRECT']\n")
	}))
	defer server.Close()
	dashboard.sourceNetwork = subscriptionNetwork(test, server)
	requestWorkspace(test, dashboard, "POST", "/backends", BackendInput{Name: "test", Kind: "mihomo", Url: server.URL}, "", 204)
	input := ProfileInput{Url: "https://example.com/private/sub?token=PRIVATE-FIXTURE"}
	requestWorkspace(test, dashboard, "POST", "/backends/primary/profiles", input, "", 201)
	requestWorkspace(test, dashboard, "PUT", "/webdav", WebdavSettings{Url: "https://example.com/dav", Username: "test", Password: new("fixture")}, "", 422)
	requestWorkspace(test, dashboard, "DELETE", path, nil, "", 204)
	items, err := dashboard.profiles()
	if err != nil || len(items) != 1 {
		test.Fatal("expected a single saved profile", err)
	}
	read := func() object {
		cfg, err := dashboard.config(items[0].Id)
		if err != nil {
			test.Fatal(err)
		}
		return cfg
	}
	before, _ := json.Marshal(read())
	for _, endpoint := range []string{"/backends/primary/profiles", "/backends/primary/profiles/" + items[0].Id + "/refresh"} {
		response := requestWorkspace(test, dashboard, "POST", endpoint, input, "", 422)
		var problem Problem
		if json.Unmarshal(response.Body.Bytes(), &problem) != nil || problem.Source == nil || problem.Source.Reason != SourceFakeIP || strings.Contains(response.Body.String(), "PRIVATE-FIXTURE") {
			test.Fatal("missing or unsafe API diagnostic")
		}
	}
	after, _ := json.Marshal(read())
	if string(before) != string(after) {
		test.Fatal("previous config was replaced on failure")
	}
}
