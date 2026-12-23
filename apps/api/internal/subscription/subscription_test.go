package subscription

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"

	"hoprism/internal/contract"
)

func TestSubscriptionPolicyChecksEveryAnswerBeforeDial(test *testing.T) {
	const fixtureDomain = "example.com"
	for _, specimen := range []struct {
		name, scheme, host string
		ips                []string
		allow, insecure    bool
		reason             contract.SourceFailureReason
	}{
		{"permission needed", "https", fixtureDomain, []string{"198.18.0.1"}, false, false, contract.SourceFakeIP},
		{"approved", "https", fixtureDomain, []string{"198.19.255.255"}, true, false, ""},
		{"other host", "https", "a.example.com", []string{"198.18.0.1"}, true, false, contract.SourceFakeIP},
		{"wrong scheme even on 443", "http", fixtureDomain, []string{"198.18.0.1"}, true, false, contract.SourcePrivate},
		{"literal not a domain", "https", "198.18.0.1", []string{"198.18.0.1"}, true, false, contract.SourcePrivate},
		{"skip verify not accepted", "https", fixtureDomain, []string{"198.18.0.1"}, true, true, contract.SourcePrivate},
		{"mixed public and fake", "https", fixtureDomain, []string{"198.18.0.1", "1.1.1.1"}, true, false, contract.SourcePrivate},
		{"mixed fake and loopback", "https", fixtureDomain, []string{"198.18.0.1", "::ffff:127.0.0.1"}, false, false, contract.SourcePrivate},
		{"re-resolved private", "https", fixtureDomain, []string{"10.8.0.1"}, true, false, contract.SourcePrivate},
		{"link local", "https", fixtureDomain, []string{"169.254.169.254"}, true, false, contract.SourcePrivate},
		{"public", "https", fixtureDomain, []string{"1.1.1.1"}, false, false, ""},
		{"public HTTP", "http", fixtureDomain, []string{"1.1.1.1"}, false, false, contract.SourcePrivate},
		{"empty", "https", fixtureDomain, nil, false, false, contract.SourceDNS},
	} {
		test.Run(specimen.name, func(test *testing.T) {
			settings := FetchOptions{Options: contract.ProfileOptions{DangerAcceptInvalidCerts: &specimen.insecure}}
			if specimen.allow {
				settings.FakeIPHosts = []string{fixtureDomain}
			}
			var ips []netip.Addr
			for _, ip := range specimen.ips {
				ips = append(ips, netip.MustParseAddr(ip))
			}
			err := (sourceTransport{settings: settings}).checkAddresses(specimen.host, specimen.scheme, ips)
			if specimen.reason != "" {
				var failure *SourceError
				if !errors.As(err, &failure) || failure.Problem.Source.Reason != specimen.reason || failure.Problem.Source.Host != specimen.host {
					test.Fatalf("want %s/%s, got %v", specimen.host, specimen.reason, err)
				}
				encoded, _ := json.Marshal(failure.Problem)
				if strings.Contains(string(encoded), "PRIVATE-FIXTURE") {
					test.Fatal("diagnostic leaked private value")
				}
			} else if err != nil {
				test.Fatal(err)
			}
		})
	}
}

func TestNormalizeHostsRejectsRestrictedAddresses(t *testing.T) {
	for _, host := range []string{"169.254.169.254", "fe80::1", "0.0.0.0", "::", "fd00:ec2::254", "224.0.0.1"} {
		if _, err := NormalizeHosts([]string{host}); err == nil {
			t.Fatalf("expected NormalizeHosts to reject restricted address %s", host)
		}
	}
	if got, err := NormalizeHosts([]string{"127.0.0.1", "10.0.0.5", "sub.internal"}); err != nil || len(got) != 3 {
		t.Fatalf("expected private/loopback/internal hosts to be allowed: got=%v err=%v", got, err)
	}
}

func TestUntrustedSourceCannotRedirectIntoTrustedHosts(t *testing.T) {
	internalSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("proxies: [{name: secret, type: direct}]"))
	}))
	defer internalSrv.Close()

	publicSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, internalSrv.URL+"/secret", http.StatusFound)
	}))
	defer publicSrv.Close()

	netCfg := &Network{
		Roots: publicSrv.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs,
		Lookup: func(_ context.Context, _, host string) ([]netip.Addr, error) {
			if host == "public.example" {
				return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
			}
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		},
		Dial: publicSrv.Client().Transport.(*http.Transport).DialContext,
	}
	_, err := ReadSubscription(t.Context(), "https://public.example/sub", []string{"127.0.0.1"}, FetchOptions{Network: netCfg})
	if err == nil {
		t.Fatal("expected redirect from untrusted public host to trusted 127.0.0.1 to fail")
	}
}
