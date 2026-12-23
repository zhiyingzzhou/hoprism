// Command hoprism runs the Hoprism API server and administrative CLI subcommands.
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"log/slog"
	"os"
	"os/signal"
	"runtime/debug"
	"syscall"
	_ "time/tzdata"

	"hoprism/internal/config"
	"hoprism/internal/platform/logging"
	"hoprism/internal/server"
	"hoprism/internal/sysinfo"
)

func main() {
	restrictProcessUmask()
	if len(os.Args) == 2 {
		switch os.Args[1] {
		case "-h", "--help", "help":
			fmt.Print(usageText())
			return
		case "-v", "--version", "version":
			fmt.Printf("hoprism %s (%s)\n", sysinfo.Version, sysinfo.Commit)
			return
		}
	}
	cfg, err := config.Load()
	if err != nil {
		log.Fatal(err)
	}
	if len(os.Args) == 3 && os.Args[1] == "reset-password" {
		if err := server.RunResetPasswordCommand(cfg, os.Args[2]); err != nil {
			log.Fatal(err)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "encrypt-credentials" {
		if err := server.EncryptCredentials(cfg); err != nil {
			log.Fatal(err)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "healthcheck" {
		if err := server.CheckHealth(cfg.Listen); err != nil {
			log.Fatal(err)
		}
		return
	}
	if len(os.Args) != 1 {
		log.Fatal("usage: hoprism [--help|--version|healthcheck|reset-password <username>|encrypt-credentials]")
	}
	if err := run(cfg); err != nil {
		log.Fatal(err)
	}
}

func usageText() string {
	return `Usage:
  hoprism                           Start the Hoprism server
  hoprism healthcheck               Check local server health
  hoprism reset-password <username> Reset and unlock a user password (HOPRISM_PASSWORD or stdin)
  hoprism encrypt-credentials       Encrypt stored credentials with HOPRISM_MASTER_KEY(_FILE)
  hoprism --version | -v            Show version information
  hoprism --help | -h               Show this help

Common environment variables:
  HOPRISM_LISTEN                    Listen address (default: 0.0.0.0:9280)
  HOPRISM_DATA                      Data directory (default: .data)
  HOPRISM_PUBLIC_ORIGIN             Public origin behind a reverse proxy (e.g. https://panel.example.com)
`
}

const (
	defaultMemoryLimitBytes = 48 << 20 // 48 MiB Go runtime soft limit
	defaultGCPercent        = 100      // Let GOMEMLIMIT govern pressure without aggressive GOGC=30 thrashing
)

func applyDefaultMemoryPolicy() {
	if os.Getenv("GOMEMLIMIT") == "" {
		debug.SetMemoryLimit(defaultMemoryLimitBytes)
	}
	if os.Getenv("GOGC") == "" {
		debug.SetGCPercent(defaultGCPercent)
	}
}

func run(cfg config.Config) error {
	applyDefaultMemoryPolicy()
	srv, err := server.New(cfg)
	if err != nil {
		if errors.Is(err, os.ErrPermission) {
			return fmt.Errorf("%w (hint: ensure the process UID/GID owns %q and %q; in Docker bind mounts run: install -d -m 700 -o 65532 -g 65532 %s %s)", err, cfg.DataDir, cfg.BackupDir, cfg.DataDir, cfg.BackupDir)
		}
		return err
	}
	defer func() { _ = srv.Close() }()

	slog.SetDefault(logging.Logger())
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return srv.Run(ctx)
}
