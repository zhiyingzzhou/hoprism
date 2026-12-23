// Package logging provides structured slog configuration, credential redaction, and HTTP telemetry.
package logging

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"runtime/debug"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"hoprism/internal/observability"
)

type requestIDContextKey struct{}

var (
	pacTokenPattern  = regexp.MustCompile(`(/proxy-pac/)[^/\s?]+(/proxy\.pac)`)
	validRequestID   = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)
	bearerPattern    = regexp.MustCompile(`(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+`)
	urlCredPattern   = regexp.MustCompile(`(?i)((?:https?|wss?)://)([^/\s@]+)@`)
	queryCredPattern = regexp.MustCompile(`(?i)([?&](?:token|access_token|api_key|secret|key|password)=)[^&#\s]+`)
	appLogger        atomic.Pointer[slog.Logger]
	requestIDPrefix  [8]byte
	requestIDSeq     atomic.Uint64
)

func init() {
	_, _ = rand.Read(requestIDPrefix[:])
	appLogger.Store(New(os.Stderr, os.Getenv("HOPRISM_LOG_LEVEL"), os.Getenv("HOPRISM_LOG_FORMAT")))
}

// New constructs a slog.Logger for the given level and output format (text or json).
func New(out io.Writer, levelName, format string) *slog.Logger {
	level := slog.LevelInfo
	switch strings.ToLower(strings.TrimSpace(levelName)) {
	case "debug":
		level = slog.LevelDebug
	case "warn", "warning":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	}
	opts := &slog.HandlerOptions{Level: level}
	if strings.EqualFold(strings.TrimSpace(format), "json") {
		return slog.New(slog.NewJSONHandler(out, opts))
	}
	return slog.New(slog.NewTextHandler(out, opts))
}

// Logger returns the active process logger.
func Logger() *slog.Logger {
	return appLogger.Load()
}

// Configure updates the active logger from configured level and format strings.
func Configure(levelName, format string) {
	if strings.TrimSpace(levelName) == "" && strings.TrimSpace(format) == "" {
		return
	}
	appLogger.Store(New(os.Stderr, levelName, format))
}

// SetLogger swaps the active logger and returns a restore callback.
func SetLogger(l *slog.Logger) func() {
	prev := appLogger.Swap(l)
	return func() { appLogger.Store(prev) }
}

func newRequestID() string {
	var buf [24]byte
	hex.Encode(buf[:16], requestIDPrefix[:])
	var seqBuf [16]byte
	s := strconv.AppendUint(seqBuf[:0], requestIDSeq.Add(1), 16)
	for i := 0; i < 8-len(s); i++ {
		buf[16+i] = '0'
	}
	copy(buf[16+max(0, 8-len(s)):], s)
	if len(s) > 8 {
		return string(buf[:16]) + string(s)
	}
	return string(buf[:24])
}

// RequestID extracts the X-Request-Id attached by TelemetryMiddleware, if present.
func RequestID(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	if id, ok := ctx.Value(requestIDContextKey{}).(string); ok {
		return id
	}
	return ""
}

// RedactError removes request credentials and capability tokens from error strings.
func RedactError(err error) string {
	if err == nil {
		return ""
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		target := sanitizeURLErrorTarget(urlErr.URL)
		inner := RedactError(urlErr.Err)
		if target != "" {
			return redactText(fmt.Sprintf("%s %q: %s", urlErr.Op, target, inner))
		}
		return redactText(fmt.Sprintf("%s: %s", urlErr.Op, inner))
	}
	return redactText(err.Error())
}

func sanitizeURLErrorTarget(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" {
		return ""
	}
	return parsed.Scheme + "://" + parsed.Host
}

func redactText(text string) string {
	msg := pacTokenPattern.ReplaceAllString(text, "${1}[REDACTED]${2}")
	msg = bearerPattern.ReplaceAllString(msg, "${1} [REDACTED]")
	msg = urlCredPattern.ReplaceAllString(msg, "${1}[REDACTED]@")
	return queryCredPattern.ReplaceAllString(msg, "${1}[REDACTED]")
}

type statusRecorder struct {
	http.ResponseWriter
	status int
	wrote  bool
}

func (rec *statusRecorder) WriteHeader(code int) {
	if !rec.wrote {
		rec.status = code
		rec.wrote = true
	}
	rec.ResponseWriter.WriteHeader(code)
}

func (rec *statusRecorder) Write(b []byte) (int, error) {
	if !rec.wrote {
		rec.status = http.StatusOK
		rec.wrote = true
	}
	return rec.ResponseWriter.Write(b)
}

func (rec *statusRecorder) Unwrap() http.ResponseWriter {
	return rec.ResponseWriter
}

func RedactPath(path string) string {
	return pacTokenPattern.ReplaceAllString(path, "${1}[REDACTED]${2}")
}

// TelemetryMiddleware assigns request IDs, recovers panics, records metrics, and logs HTTP responses.
func TelemetryMiddleware(metrics *observability.Registry, panicWriter func(http.ResponseWriter, *http.Request), next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := RedactPath(r.URL.Path)
		rid := r.Header.Get("X-Request-Id")
		if !validRequestID.MatchString(rid) {
			rid = newRequestID()
		}
		w.Header().Set("X-Request-Id", rid)
		req := r.WithContext(context.WithValue(r.Context(), requestIDContextKey{}, rid))
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		start := time.Now()
		defer func() {
			if recovered := recover(); recovered != nil {
				Logger().Error("http panic recovered",
					"request_id", rid,
					"method", r.Method,
					"path", path,
					"panic", redactText(fmt.Sprint(recovered)),
					"stack", string(debug.Stack()),
				)
				if !rec.wrote && panicWriter != nil {
					panicWriter(rec, req)
				}
			}
			elapsed := time.Since(start)
			if metrics != nil {
				metrics.ObserveHTTP(r.Method, rec.status, elapsed.Seconds())
			}
			if r.URL.Path == "/api/health" && rec.status < 400 && elapsed < time.Second {
				Logger().Debug("http request", "request_id", rid, "method", r.Method, "path", path, "status", rec.status, "duration_ms", elapsed.Milliseconds())
				return
			}
			switch {
			case rec.status >= 500:
				Logger().Error("http server error", "request_id", rid, "method", r.Method, "path", path, "status", rec.status, "duration_ms", elapsed.Milliseconds())
			case elapsed >= time.Second:
				Logger().Warn("slow http request", "request_id", rid, "method", r.Method, "path", path, "status", rec.status, "duration_ms", elapsed.Milliseconds())
			case rec.status >= 400:
				Logger().Warn("http client error", "request_id", rid, "method", r.Method, "path", path, "status", rec.status, "duration_ms", elapsed.Milliseconds())
			default:
				Logger().Debug("http request", "request_id", rid, "method", r.Method, "path", path, "status", rec.status, "duration_ms", elapsed.Milliseconds())
			}
		}()
		next.ServeHTTP(rec, req)
	})
}
