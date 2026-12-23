package server

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"hoprism/internal/contract"
)

func TestBackendIpInfoErrors(t *testing.T) {
	t.Run("no HTTP or mixed port returns 422", func(t *testing.T) {
		controller := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, `{"port":0,"mixed-port":0,"socks-port":7891}`)
		}))
		defer controller.Close()

		dashboard := isolatedApp(t, controller.URL)
		result := httptest.NewRecorder()
		dashboard.BackendIpInfo(result, httptest.NewRequest(http.MethodGet, "/ip-info", nil), "primary", contract.BackendIpInfoParams{})
		if result.Code != http.StatusUnprocessableEntity || !strings.Contains(result.Body.String(), "HTTP 或混合代理端口") {
			t.Fatalf("unexpected response: %d %s", result.Code, result.Body.String())
		}
	})

	t.Run("controller auth error returns 502", func(t *testing.T) {
		controller := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{}`)
		}))
		defer controller.Close()

		dashboard := isolatedApp(t, controller.URL)
		result := httptest.NewRecorder()
		dashboard.BackendIpInfo(result, httptest.NewRequest(http.MethodGet, "/ip-info", nil), "primary", contract.BackendIpInfoParams{})
		if result.Code != http.StatusBadGateway || !strings.Contains(result.Body.String(), `"controller"`) {
			t.Fatalf("unexpected response: %d %s", result.Code, result.Body.String())
		}
	})

	t.Run("unreachable proxy port fast-fails with 502", func(t *testing.T) {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		closedPort := ln.Addr().(*net.TCPAddr).Port
		_ = ln.Close()

		controller := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
			_, _ = fmt.Fprintf(w, `{"mixed-port":%d}`, closedPort)
		}))
		defer controller.Close()

		dashboard := isolatedApp(t, controller.URL)
		result := httptest.NewRecorder()
		dashboard.BackendIpInfo(result, httptest.NewRequest(http.MethodGet, "/ip-info", nil), "primary", contract.BackendIpInfoParams{})
		if result.Code != http.StatusBadGateway || !strings.Contains(result.Body.String(), "无法连接内核代理端口") {
			t.Fatalf("unexpected response: %d %s", result.Code, result.Body.String())
		}
	})

	t.Run("stale X-Hoprism-Source returns 409", func(t *testing.T) {
		controller := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, `{"mixed-port":7890}`)
		}))
		defer controller.Close()

		dashboard := isolatedApp(t, controller.URL)
		stale := "stale-source-version"
		result := httptest.NewRecorder()
		dashboard.BackendIpInfo(result, httptest.NewRequest(http.MethodGet, "/ip-info", nil), "primary", contract.BackendIpInfoParams{
			XHoprismSource: &stale,
		})
		if result.Code != http.StatusConflict || !strings.Contains(result.Body.String(), "source_changed") {
			t.Fatalf("unexpected response: %d %s", result.Code, result.Body.String())
		}
	})
}
