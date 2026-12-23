// Package config loads and validates runtime configuration from environment variables.
package config

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"hoprism/internal/security"
)

// Config captures runtime options for the Hoprism API server.
type Config struct {
	Listen                 string
	DataDir                string
	DataFile               string
	BackupDir              string
	WebDir                 string
	PublicOrigin           *url.URL
	PublicOrigins          []*url.URL
	SuggestedURL           string
	MasterKey              string
	MasterKeyFile          string
	SessionSecret          string
	TrustedProxyCIDRs      string
	MetricsEnabled         bool
	MetricsListen          string
	MetricsToken           string
	MetricsRollupEnabled   bool
	BackgroundLogs         bool
	GeoIPDetectLocalIP     bool
	LogLevel               string
	LogFormat              string
	SelfUpdateEnabled      bool
	SelfUpdateCheckEnabled bool
	Supervised             *bool
	SelfUpdateRepo         string
	SelfUpdateFeedURL      string
	SelfUpdateRuntimeDir   string
	SelfUpdateBinary       string
	SelfUpdateBackupDir    string
	ImageVersion           string
}

// Env returns the trimmed named environment variable or fallback when unset or blank.
func Env(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

// Load reads server configuration from the current process environment.
func Load() (Config, error) {
	publicOrigins, err := security.PanelOrigins(strings.TrimSpace(os.Getenv("HOPRISM_PUBLIC_ORIGIN")))
	if err != nil {
		return Config{}, err
	}
	var publicOrigin *url.URL
	if len(publicOrigins) > 0 {
		publicOrigin = publicOrigins[0]
	}
	dataDir, err := filepath.Abs(Env("HOPRISM_DATA", ".data"))
	if err != nil {
		return Config{}, err
	}
	backupDir, err := filepath.Abs(Env("HOPRISM_BACKUPS", filepath.Join(dataDir, "backups")))
	if err != nil {
		return Config{}, err
	}
	dataFile := filepath.Join(dataDir, "hoprism.db")
	runtimeDir, err := filepath.Abs(Env("HOPRISM_SELF_UPDATE_RUNTIME_DIR", filepath.Join(dataDir, ".hoprism-update")))
	if err != nil {
		return Config{}, err
	}
	selfUpdateBackupDir, err := filepath.Abs(Env("HOPRISM_SELF_UPDATE_BACKUP_DIR", filepath.Join(runtimeDir, "backups")))
	if err != nil {
		return Config{}, err
	}
	metricsEnabled, err := parseEnvBool("HOPRISM_METRICS_ENABLED", false)
	if err != nil {
		return Config{}, err
	}
	metricsRollupEnabled, err := parseEnvBool("HOPRISM_METRICS_ROLLUP_ENABLED", true)
	if err != nil {
		return Config{}, err
	}
	backgroundLogs, err := parseEnvBool("HOPRISM_BACKGROUND_LOGS", true)
	if err != nil {
		return Config{}, err
	}
	geoIPDetectLocalIP, err := parseEnvBool("HOPRISM_GEOIP_DETECT_LOCAL_IP", false)
	if err != nil {
		return Config{}, err
	}
	selfUpdateEnabled, err := parseEnvBool("HOPRISM_SELF_UPDATE_ENABLED", false)
	if err != nil {
		return Config{}, err
	}
	selfUpdateCheckEnabled, err := parseEnvBool("HOPRISM_SELF_UPDATE_CHECK_ENABLED", true)
	if err != nil {
		return Config{}, err
	}
	supervised, err := parseOptionalEnvBool("HOPRISM_SUPERVISED")
	if err != nil {
		return Config{}, err
	}
	metricsListen := strings.TrimSpace(os.Getenv("HOPRISM_METRICS_LISTEN"))
	metricsToken := strings.TrimSpace(os.Getenv("HOPRISM_METRICS_TOKEN"))
	if metricsEnabled && metricsListen != "" && metricsToken == "" {
		host, _, err := net.SplitHostPort(metricsListen)
		addr, parseErr := netip.ParseAddr(host)
		isLoopback := (parseErr == nil && addr.Unmap().IsLoopback()) || strings.EqualFold(host, "localhost")
		if err != nil || !isLoopback {
			return Config{}, errors.New("set HOPRISM_METRICS_TOKEN or bind the metrics listener to a loopback IP")
		}
	}
	return Config{
		Listen:                 Env("HOPRISM_LISTEN", "0.0.0.0:9280"),
		DataDir:                dataDir,
		DataFile:               dataFile,
		BackupDir:              backupDir,
		WebDir:                 strings.TrimSpace(os.Getenv("HOPRISM_WEB_DIR")),
		PublicOrigin:           publicOrigin,
		PublicOrigins:          publicOrigins,
		SuggestedURL:           Env("HOPRISM_SUGGESTED_URL", "http://127.0.0.1:9090"),
		MasterKey:              strings.TrimSpace(os.Getenv("HOPRISM_MASTER_KEY")),
		MasterKeyFile:          strings.TrimSpace(os.Getenv("HOPRISM_MASTER_KEY_FILE")),
		SessionSecret:          strings.TrimSpace(os.Getenv("HOPRISM_SESSION_SECRET")),
		TrustedProxyCIDRs:      strings.TrimSpace(os.Getenv("HOPRISM_AUTH_TRUSTED_PROXY_CIDRS")),
		MetricsEnabled:         metricsEnabled,
		MetricsListen:          metricsListen,
		MetricsToken:           metricsToken,
		MetricsRollupEnabled:   metricsRollupEnabled,
		BackgroundLogs:         backgroundLogs,
		GeoIPDetectLocalIP:     geoIPDetectLocalIP,
		LogLevel:               strings.TrimSpace(os.Getenv("HOPRISM_LOG_LEVEL")),
		LogFormat:              strings.TrimSpace(os.Getenv("HOPRISM_LOG_FORMAT")),
		SelfUpdateEnabled:      selfUpdateEnabled,
		SelfUpdateCheckEnabled: selfUpdateCheckEnabled,
		Supervised:             supervised,
		SelfUpdateRepo:         Env("HOPRISM_SELF_UPDATE_REPO", "zhiyingzzhou/hoprism"),
		SelfUpdateFeedURL:      strings.TrimSpace(os.Getenv("HOPRISM_SELF_UPDATE_FEED_URL")),
		SelfUpdateRuntimeDir:   runtimeDir,
		SelfUpdateBinary:       strings.TrimSpace(os.Getenv("HOPRISM_SELF_UPDATE_BINARY")),
		SelfUpdateBackupDir:    selfUpdateBackupDir,
		ImageVersion:           strings.TrimSpace(os.Getenv("HOPRISM_IMAGE_VERSION")),
	}, nil
}

func parseEnvBool(key string, fallback bool) (bool, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	switch strings.ToLower(raw) {
	case "1", "true", "on", "yes":
		return true, nil
	case "0", "false", "off", "no":
		return false, nil
	default:
		return false, fmt.Errorf("invalid boolean value %q for %s", raw, key)
	}
}

func parseOptionalEnvBool(key string) (*bool, error) {
	if strings.TrimSpace(os.Getenv(key)) == "" {
		return nil, nil
	}
	b, err := parseEnvBool(key, false)
	if err != nil {
		return nil, err
	}
	return &b, nil
}
