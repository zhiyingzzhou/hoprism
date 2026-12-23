package config

import (
	"strings"
	"testing"
)

func TestMetricsListenerRequiresTokenOutsideLoopback(t *testing.T) {
	t.Setenv("HOPRISM_PUBLIC_ORIGIN", "")
	t.Setenv("HOPRISM_METRICS_ENABLED", "true")
	t.Setenv("HOPRISM_METRICS_TOKEN", " ")
	for _, listen := range []string{"0.0.0.0:9091", "[::]:9091", ":9091"} {
		t.Setenv("HOPRISM_METRICS_LISTEN", listen)
		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "HOPRISM_METRICS_TOKEN") {
			t.Fatalf("%s: %v", listen, err)
		}
	}
	t.Setenv("HOPRISM_METRICS_LISTEN", "[::1]:9091")
	if _, err := Load(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOPRISM_METRICS_LISTEN", ":9091")
	t.Setenv("HOPRISM_METRICS_TOKEN", " test ")
	if cfg, err := Load(); err != nil || cfg.MetricsToken != "test" {
		t.Fatalf("token not loaded: %v", err)
	}
}

func TestLoadRejectsInvalidBooleans(t *testing.T) {
	t.Setenv("HOPRISM_SELF_UPDATE_CHECK_ENABLED", "disabled")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "HOPRISM_SELF_UPDATE_CHECK_ENABLED") {
		t.Fatalf("expected invalid boolean error, got %v", err)
	}
}
