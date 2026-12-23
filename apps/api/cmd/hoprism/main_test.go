package main

import (
	"path/filepath"
	"runtime/debug"
	"strings"
	"testing"

	"hoprism/internal/config"
	"hoprism/internal/server"
)

func TestStartupRejectsInvalidListenAddress(t *testing.T) {
	dir := t.TempDir()
	err := run(config.Config{DataDir: dir, DataFile: filepath.Join(dir, "test.db"), Listen: "invalid"})
	if err == nil {
		t.Fatal("expected invalid listen address to fail")
	}
}

func TestResetPasswordCommandRejectsMissingUser(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOPRISM_PASSWORD", "NewStrongPass123!")
	err := server.RunResetPasswordCommand(config.Config{DataDir: dir, DataFile: filepath.Join(dir, "test.db")}, "missing-admin")
	if err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("unexpected reset-password result: %v", err)
	}
}

func TestApplyDefaultMemoryPolicy(t *testing.T) {
	prevLimit := debug.SetMemoryLimit(-1)
	prevGC := debug.SetGCPercent(-1)
	defer func() {
		debug.SetMemoryLimit(prevLimit)
		debug.SetGCPercent(prevGC)
	}()

	t.Setenv("GOMEMLIMIT", "")
	t.Setenv("GOGC", "")
	applyDefaultMemoryPolicy()
	if got := debug.SetMemoryLimit(-1); got != defaultMemoryLimitBytes {
		t.Fatalf("memory limit = %d, want %d", got, defaultMemoryLimitBytes)
	}
	if got := debug.SetGCPercent(-1); got != defaultGCPercent {
		t.Fatalf("gc percent = %d, want %d", got, defaultGCPercent)
	}

	debug.SetMemoryLimit(200 << 20)
	debug.SetGCPercent(100)
	t.Setenv("GOMEMLIMIT", "200MiB")
	t.Setenv("GOGC", "100")
	applyDefaultMemoryPolicy()
	if got := debug.SetMemoryLimit(-1); got != 200<<20 {
		t.Fatalf("explicit GOMEMLIMIT overridden: got %d", got)
	}
	if got := debug.SetGCPercent(-1); got != 100 {
		t.Fatalf("explicit GOGC overridden: got %d", got)
	}
}
