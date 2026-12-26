// Package server implements the Hoprism HTTP API, background workers, and embedded panel serving.
package server

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/maphash"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	corelog "github.com/metacubex/mihomo/log"

	"hoprism/internal/config"
	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/geoip"
	"hoprism/internal/observability"
	"hoprism/internal/platform/fsutil"
	"hoprism/internal/platform/jsbox"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/problem"
	"hoprism/internal/security"
	"hoprism/internal/store"
	"hoprism/internal/stream"
	"hoprism/internal/subscription"
	"hoprism/internal/systemupdate"
	"hoprism/internal/webui"
)

func init() { corelog.SetLevel(corelog.SILENT) }

type object = map[string]any

const (
	maxInput        = subscription.MaxInputBytes
	settingsLimit   = 64 << 10
	panelCSPDefault = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
)

// A per-server seed keeps the lock table bounded even for arbitrary path IDs.
// A collision only serializes unrelated work. Restores keep the same table.
type backendLocks struct {
	seed   maphash.Seed
	guards [4096]sync.Mutex
}

// Server hosts the Hoprism HTTP handlers, persistence handles, and background loops.
// Lock order: backendLock(id) -> lifecycle -> bindings -> snapshotMu -> rollup.flushMu -> rollup.mu -> hub.mu;
// GeoIP updates reserve a non-blocking slot. geoState.mu is a leaf lock.
type Server struct {
	cfg                 config.Config
	dataLock            io.Closer
	db, readDB          *sql.DB
	dbWriteSeq          *atomic.Uint64
	wsCache             *workspaceCache
	jsPool              *jsbox.Pool
	probeURLCache       *probeValidationCache
	coreProxyCache      *coreProxyTTLCache
	rulesSummaryCache   *rulesSummaryFlight
	instance            string
	streams             *stream.Hub
	geo                 *geoip.Enricher
	geoUpdating         *atomic.Bool
	geoState            *geoRuntimeState
	updater             *systemupdate.Service
	restartCtrl         *restartController
	sourceNetwork       *subscription.Network
	cipher              *security.Cipher
	auth                *security.Authenticator
	metrics             *observability.Registry
	rollup              *rollupCollector
	applyMu, snapshotMu *sync.Mutex
	setupMu             *sync.Mutex
	libraryLocks        *backendLocks
	lifecycle, bindings *sync.RWMutex
	scriptSlots         chan struct{}
	snapshotCryptoSlots chan struct{}
	logNotify           chan struct{}
	trafficNotify       chan struct{}
	bgCtx               context.Context
	bgCancel            context.CancelFunc
	bgWG                *sync.WaitGroup
	startedAt           time.Time
}

// Open loads environment configuration via config.Load and initializes a Server.
func Open() (*Server, error) {
	cfg, err := config.Load()
	if err != nil {
		return nil, err
	}
	return New(cfg)
}

// New initializes storage, authentication, stream hub, and workspace defaults for cfg.
func New(cfg config.Config) (*Server, error) {
	logging.Configure(cfg.LogLevel, cfg.LogFormat)
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, err
	}
	dataLock, err := fsutil.AcquireProcessLock(filepath.Join(cfg.DataDir, "hoprism.lock"))
	if err != nil {
		return nil, err
	}
	db, readDB, dbWriteSeq, err := store.OpenPairWithSeq(cfg.DataFile)
	if err != nil {
		_ = dataLock.Close()
		return nil, err
	}
	closeInit := func() {
		_ = errors.Join(readDB.Close(), db.Close(), dataLock.Close())
	}
	if err = store.Initialize(db); err != nil {
		closeInit()
		return nil, err
	}
	_ = os.Chmod(cfg.DataFile, 0o600)
	cipher, err := security.NewCipher(cfg.MasterKey, cfg.MasterKeyFile)
	if err != nil {
		closeInit()
		return nil, err
	}
	sessionSecret, err := loadOrCreateSessionSecret(db, cfg.SessionSecret, cfg.DataDir, cipher)
	if err == nil && cfg.SessionSecret != "" {
		_, err = db.Exec(`DELETE FROM kv WHERE k='auth-session-secret'`)
	}
	if err != nil {
		closeInit()
		return nil, err
	}
	sessionEpoch, err := loadOrCreateSessionEpoch(db)
	if err != nil {
		closeInit()
		return nil, err
	}
	auth, err := security.NewAuthenticator(security.AuthOptions{
		TrustedProxyCIDRs: cfg.TrustedProxyCIDRs,
		SessionSecret:     sessionSecret,
		SessionEpoch:      sessionEpoch,
		PublicOrigin:      cfg.PublicOrigin,
		PublicOrigins:     cfg.PublicOrigins,
	})
	if err != nil {
		closeInit()
		return nil, err
	}
	if cfg.PublicOrigin != nil && strings.TrimSpace(cfg.TrustedProxyCIDRs) == "" {
		logging.Logger().Warn("HOPRISM_PUBLIC_ORIGIN is configured without HOPRISM_AUTH_TRUSTED_PROXY_CIDRS; reverse-proxied login attempts will share one rate-limit bucket and audit IP")
	}
	restartCtrl := new(restartController)
	bgCtx, bgCancel := context.WithCancel(context.Background())
	var rollup *rollupCollector
	if cfg.MetricsRollupEnabled {
		rollup = newRollupCollector()
	}
	scriptSlotCount := min(max(runtime.GOMAXPROCS(0), 2), 4)
	srv := &Server{
		cfg:                 cfg,
		dataLock:            dataLock,
		db:                  db,
		readDB:              readDB,
		dbWriteSeq:          dbWriteSeq,
		wsCache:             newWorkspaceCache(),
		jsPool:              jsbox.NewPool(min(scriptSlotCount, 2)),
		probeURLCache:       newProbeValidationCache(),
		coreProxyCache:      newCoreProxyTTLCache(),
		rulesSummaryCache:   newRulesSummaryFlight(),
		streams:             newHub(),
		geo:                 geoip.NewEnricherWithOptions(coreclient.HTTPClient(), cfg.GeoIPDetectLocalIP),
		geoUpdating:         new(atomic.Bool),
		geoState:            newGeoRuntimeState(),
		restartCtrl:         restartCtrl,
		cipher:              cipher,
		auth:                auth,
		metrics:             observability.NewRegistry(),
		rollup:              rollup,
		applyMu:             new(sync.Mutex),
		snapshotMu:          new(sync.Mutex),
		setupMu:             new(sync.Mutex),
		libraryLocks:        &backendLocks{seed: maphash.MakeSeed()},
		lifecycle:           new(sync.RWMutex),
		bindings:            new(sync.RWMutex),
		scriptSlots:         make(chan struct{}, scriptSlotCount),
		snapshotCryptoSlots: make(chan struct{}, 1),
		logNotify:           make(chan struct{}, 1),
		trafficNotify:       make(chan struct{}, 1),
		bgCtx:               bgCtx,
		bgCancel:            bgCancel,
		bgWG:                new(sync.WaitGroup),
		startedAt:           time.Now().UTC(),
	}
	srv.updater = systemupdate.NewService(systemupdate.Options{
		Enabled:           cfg.SelfUpdateEnabled,
		DisableCheck:      !cfg.SelfUpdateCheckEnabled,
		Supervised:        cfg.Supervised,
		Repo:              cfg.SelfUpdateRepo,
		FeedURL:           cfg.SelfUpdateFeedURL,
		CheckProxy:        srv.updateCheckProxy,
		RuntimeDir:        cfg.SelfUpdateRuntimeDir,
		BackupDir:         cfg.SelfUpdateBackupDir,
		BinaryPath:        cfg.SelfUpdateBinary,
		WebDir:            cfg.WebDir,
		ImageVersion:      cfg.ImageVersion,
		OnRestart:         restartCtrl.trigger,
		SupportedDBSchema: store.CurrentSchemaVersion,
		CurrentDBSchemaVersion: func() int {
			version, _ := store.ReadSchemaVersion(readDB)
			return version
		},
	})
	_ = srv.updater.InitializeState()
	if rollup != nil {
		srv.streams.OnTrafficFrame = func(backend, metricsEpoch, sourceVersion string, raw []byte) {
			srv.rollup.recordTrafficWithIdentity(backend, metricsEpoch, sourceVersion, raw, time.Now().UTC())
		}
	}
	srv.streams.EnrichConnections = func(ep stream.Endpoint, raw []byte) []byte {
		return srv.geo.EnrichConnections(geoip.LookupEndpoint{
			ID:     ep.ID,
			Kind:   ep.Kind,
			URL:    ep.URL,
			Secret: ep.Secret,
		}, raw)
	}
	srv.streams.EnrichSingleConnection = func(ep stream.Endpoint, item []byte) ([]byte, bool) {
		return srv.geo.EnrichSingleConnection(geoip.LookupEndpoint{
			ID:     ep.ID,
			Kind:   ep.Kind,
			URL:    ep.URL,
			Secret: ep.Secret,
		}, item)
	}
	srv.streams.GeoGeneration = srv.geo.DBGeneration
	if err := srv.prepareWorkspace(); err != nil {
		_ = srv.Close()
		return nil, err
	}
	if err := srv.reloadAuthSnapshot(); err != nil {
		_ = srv.Close()
		return nil, err
	}
	cleanStaleSnapshotFiles(cfg.BackupDir)
	srv.loadPersistedGeoIP()
	return srv, nil
}

// Close stops background tasks and closes the enricher, updater, and underlying SQLite handles.
func (s *Server) Close() error {
	if s.bgCancel != nil {
		s.bgCancel()
	}
	if s.streams != nil {
		s.streams.Close()
	}
	if s.bgWG != nil {
		s.bgWG.Wait()
	}
	if s.updater != nil {
		s.updater.Shutdown()
	}
	if s.geo != nil {
		s.geo.Close()
	}
	if s.jsPool != nil {
		s.jsPool.Close()
	}
	var errs []error
	if s.readDB != nil {
		errs = append(errs, s.readDB.Close())
	}
	if s.db != nil {
		errs = append(errs, s.db.Close())
	}
	if s.dataLock != nil {
		errs = append(errs, s.dataLock.Close())
		s.dataLock = nil
	}
	return errors.Join(errs...)
}

// HealthCheck implements GET /api/health for the OpenAPI server interface.
func (s *Server) HealthCheck(w http.ResponseWriter, _ *http.Request) {
	problem.WriteJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) launchBackground(fn func(context.Context)) {
	if s == nil || s.bgWG == nil || s.bgCtx == nil {
		go fn(context.Background())
		return
	}
	s.bgWG.Go(func() { fn(s.bgCtx) })
}

func (s *Server) telemetryPanicWriter(w http.ResponseWriter, r *http.Request) {
	problem.WriteCoded(
		w,
		r,
		http.StatusInternalServerError,
		"INTERNAL_ERROR",
		"服务内部异常，请稍后重试。",
		"Internal server error; please try again later.",
	)
}

func (s *Server) apiHandler() http.Handler {
	mux := &policyMux{ServeMux: http.NewServeMux(), server: s}
	api := contract.HandlerWithOptions(s, contract.StdHTTPServerOptions{
		BaseRouter:  mux,
		BaseURL:     "/api",
		Middlewares: []contract.MiddlewareFunc{s.instanceBoundary},
		ErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			writeContractParamError(w, r, err)
		},
	})
	if mux.registered != len(routePolicies) {
		panic("route boundary count mismatch")
	}
	authed := apiGzipMiddleware(s.authMiddleware(api))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		setSecurityHeaders(w)
		if r.URL.Path == "/metrics" || r.URL.Path == "/api/metrics" {
			if !s.cfg.MetricsEnabled || s.cfg.MetricsListen != "" {
				problem.WriteCoded(w, r, http.StatusNotFound, "METRICS_DISABLED", "未启用面板指标接口", "Panel metrics are disabled.")
				return
			}
			if s.cfg.MetricsToken == "" && !s.acceptsPanelRequest(r) {
				problem.WriteCoded(
					w,
					r,
					http.StatusForbidden,
					"FORBIDDEN",
					"只允许来自本机、IP 地址或已配置面板域名的同源访问（域名或反代请配置 HOPRISM_PUBLIC_ORIGIN 并透传 Host 头）",
					"Requests are restricted to same-origin access from localhost, an IP address, or HOPRISM_PUBLIC_ORIGIN (ensure reverse proxies forward the Host header).",
				)
				return
			}
			handler := http.Handler(http.HandlerFunc(s.ReadMetrics))
			if s.cfg.MetricsToken == "" && s.auth != nil {
				handler = s.authMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if p := requestPrincipal(r.Context()); !p.IsAdmin() {
						problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "需要管理员权限才能访问指标", "Administrator privileges are required to read metrics.")
						return
					}
					s.ReadMetrics(w, r)
				}))
			}
			handler.ServeHTTP(w, r)
			return
		}
		isPublicHealth := r.Method == http.MethodGet && r.URL.Path == "/api/health"
		if !isPublicHealth && !isPublicPAC(r) && !s.acceptsPanelRequest(r) {
			problem.WriteCoded(
				w,
				r,
				http.StatusForbidden,
				"FORBIDDEN",
				"只允许来自本机、IP 地址或已配置面板域名的同源访问（域名或反代请配置 HOPRISM_PUBLIC_ORIGIN 并透传 Host 头）",
				"Requests are restricted to same-origin access from localhost, an IP address, or HOPRISM_PUBLIC_ORIGIN (ensure reverse proxies forward the Host header).",
			)
			return
		}
		authed.ServeHTTP(w, r)
	})
}

// Routes constructs the full HTTP handler for /api, optional /metrics, and telemetry/auth/origin middleware.
func (s *Server) Routes() http.Handler {
	return logging.TelemetryMiddleware(s.metrics, s.telemetryPanicWriter, s.apiHandler())
}

func writeContractParamError(w http.ResponseWriter, r *http.Request, err error) {
	var reqParam *contract.RequiredParamError
	if errors.As(err, &reqParam) {
		problem.WriteFieldCoded(
			w,
			r,
			http.StatusBadRequest,
			reqParam.ParamName,
			"REQUIRED_PARAM",
			fmt.Sprintf("缺少必填参数：%s", reqParam.ParamName),
			fmt.Sprintf("Missing required parameter: %s.", reqParam.ParamName),
		)
		return
	}
	var reqHeader *contract.RequiredHeaderError
	if errors.As(err, &reqHeader) {
		if strings.EqualFold(reqHeader.ParamName, "X-Hoprism-Source") {
			writeSourceRequired(w, r)
			return
		}
		problem.WriteFieldCoded(
			w,
			r,
			http.StatusBadRequest,
			reqHeader.ParamName,
			"REQUIRED_HEADER",
			fmt.Sprintf("缺少必填请求头：%s", reqHeader.ParamName),
			fmt.Sprintf("Missing required header: %s.", reqHeader.ParamName),
		)
		return
	}
	var badFormat *contract.InvalidParamFormatError
	if errors.As(err, &badFormat) {
		problem.WriteFieldCoded(
			w,
			r,
			http.StatusBadRequest,
			badFormat.ParamName,
			"INVALID_PARAM",
			fmt.Sprintf("参数 %s 格式无效。", badFormat.ParamName),
			fmt.Sprintf("Invalid format for parameter %s.", badFormat.ParamName),
		)
		return
	}
	var tooMany *contract.TooManyValuesForParamError
	if errors.As(err, &tooMany) {
		problem.WriteFieldCoded(
			w,
			r,
			http.StatusBadRequest,
			tooMany.ParamName,
			"INVALID_PARAM",
			fmt.Sprintf("参数 %s 仅允许提供单个值。", tooMany.ParamName),
			fmt.Sprintf("Expected a single value for parameter %s.", tooMany.ParamName),
		)
		return
	}
	problem.WriteCoded(
		w,
		r,
		http.StatusBadRequest,
		"INVALID_PARAM",
		"请求参数无效。",
		"Invalid request parameters.",
	)
}

// Run starts background loops, optional static panel serving, optional dedicated metrics listener,
// and blocks serving HTTP until ctx is canceled.
func (s *Server) Run(ctx context.Context) error {
	api := s.apiHandler()
	wrapOuter := func(next http.Handler) http.Handler {
		return logging.TelemetryMiddleware(s.metrics, s.telemetryPanicWriter, next)
	}
	handler := wrapOuter(api)
	if s.cfg.WebDir != "" {
		root, err := os.OpenRoot(s.cfg.WebDir)
		if err != nil {
			return fmt.Errorf("panel assets: %w", err)
		}
		defer func() { _ = root.Close() }()
		if index, err := root.Stat("index.html"); err != nil || !index.Mode().IsRegular() {
			return errors.New("panel assets: missing index.html")
		}
		handler = wrapOuter(panelHandlerWithBoot(api, http.FS(root.FS()), s.resolveBootHint))
	} else if embedded := webui.EmbeddedFS(); embedded != nil {
		handler = wrapOuter(panelHandlerWithOptions(api, embedded, s.resolveBootHint, true))
	}
	runCtx, cancelRun := context.WithCancel(ctx)
	defer cancelRun()
	// Close can return while a handler is unwinding or a WebSocket is still
	// hijacked. Drain those handlers before closing the database and web root.
	var handlers sync.RWMutex
	track := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			handlers.RLock()
			defer handlers.RUnlock()
			if runCtx.Err() != nil {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
	if s.restartCtrl != nil {
		s.restartCtrl.setCancel(cancelRun)
		defer s.restartCtrl.setCancel(nil)
	}
	var workers sync.WaitGroup
	workers.Go(func() { s.schedule(runCtx) })
	workers.Go(func() { s.runRollupLoop(runCtx) })
	workers.Go(func() { s.runLogCollector(runCtx) })
	workers.Go(func() { s.runTrafficCollector(runCtx) })
	srv := &http.Server{
		Addr:        s.cfg.Listen,
		Handler:     track(handler),
		ReadTimeout: 2 * time.Minute, WriteTimeout: 3 * time.Minute,
		BaseContext:       func(net.Listener) context.Context { return runCtx },
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       70 * time.Second,
	}
	var metricsSrv *http.Server
	if s.cfg.MetricsEnabled && s.cfg.MetricsListen != "" {
		mux := http.NewServeMux()
		mux.HandleFunc("/metrics", s.metricsHandler())
		metricsSrv = &http.Server{
			Addr:        s.cfg.MetricsListen,
			Handler:     track(logging.TelemetryMiddleware(nil, s.telemetryPanicWriter, mux)),
			BaseContext: func(net.Listener) context.Context { return runCtx },
			ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second,
			ReadHeaderTimeout: 5 * time.Second,
			IdleTimeout:       30 * time.Second,
		}
		workers.Go(func() {
			logging.Logger().Info("Prometheus metrics listening", "addr", s.cfg.MetricsListen)
			if err := metricsSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				logging.Logger().Error("metrics server stopped", "error", err)
			}
		})
	}
	shutdown := func(server *http.Server) {
		<-runCtx.Done()
		timeout, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(timeout); err != nil {
			logging.Logger().Warn("forcing HTTP server shutdown", "addr", server.Addr, "error", errors.Join(err, server.Close()))
		}
	}
	workers.Go(func() { shutdown(srv) })
	if metricsSrv != nil {
		workers.Go(func() { shutdown(metricsSrv) })
	}
	logging.Logger().Info("Hoprism listening", "addr", srv.Addr)
	err := srv.ListenAndServe()
	cancelRun()
	s.streams.Close()
	workers.Wait()
	handlers.Lock()
	defer handlers.Unlock()
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// CheckHealth probes the local API listener's /api/health endpoint directly without environment proxies.
func CheckHealth(listen string) error {
	host, port, err := net.SplitHostPort(listen)
	if err != nil {
		return err
	}
	switch host {
	case "", "0.0.0.0":
		host = "127.0.0.1"
	case "::":
		host = "::1"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+net.JoinHostPort(host, port)+"/api/health", nil)
	if err != nil {
		return err
	}
	transport := &http.Transport{DisableKeepAlives: true}
	response, err := transport.RoundTrip(request)
	if err != nil {
		return err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("health check: %s", response.Status)
	}
	return nil
}

func (s *Server) reader() *sql.DB {
	if s.readDB != nil {
		return s.readDB
	}
	return s.db
}

func (s *Server) resolveBootHint(r *http.Request) bootHint {
	lang := problem.RequestLanguage(r)
	if s.auth == nil || s.auth.Snapshot().SetupRequired {
		return bootHint{
			surface: bootSurfaceAuthSetup,
			lang:    lang,
			private: true,
		}
	}
	principal, ok := s.auth.Authenticate(r)
	if !ok {
		return bootHint{
			surface: bootSurfaceAuthLocal,
			lang:    lang,
			private: true,
		}
	}
	if s.lifecycle != nil {
		s.lifecycle.RLock()
		defer s.lifecycle.RUnlock()
	}
	if saved := s.savedPanelLanguage(r.Context(), principal.User.ID); saved != "" {
		lang = saved
	}
	if ws, err := s.currentWorkspace(); err == nil {
		hasAny := len(ws.backendsOrder) > 0
		hasVisible := false
		for _, id := range ws.backendsOrder {
			if principal.CanReadBackend(id) {
				hasVisible = true
				break
			}
		}
		surface := bootSurfacePending
		if hasVisible {
			surface = bootSurfaceWorkspace
		} else if !hasAny && principal.IsAdmin() {
			surface = bootSurfaceFirstConnect
		}
		return bootHint{surface: surface, lang: lang, private: true}
	}
	rows, err := s.reader().QueryContext(r.Context(), `SELECT id FROM backends`)
	if err != nil {
		return bootHint{surface: bootSurfacePending, lang: lang, private: true}
	}
	defer func() { _ = rows.Close() }()
	hasAny := false
	hasVisible := false
	for rows.Next() {
		var id string
		if rows.Scan(&id) != nil {
			continue
		}
		hasAny = true
		if principal.CanReadBackend(id) {
			hasVisible = true
			break
		}
	}
	if rows.Err() != nil {
		return bootHint{surface: bootSurfacePending, lang: lang, private: true}
	}
	surface := bootSurfacePending
	if hasVisible {
		surface = bootSurfaceWorkspace
	} else if !hasAny && principal.IsAdmin() {
		surface = bootSurfaceFirstConnect
	}
	return bootHint{surface: surface, lang: lang, private: true}
}

func (s *Server) savedPanelLanguage(ctx context.Context, userID string) string {
	if s == nil || (s.readDB == nil && s.db == nil) {
		return ""
	}
	if ws, err := s.currentWorkspace(); err == nil {
		if userID != "" {
			if up, ok := ws.userPrefs[userID]; ok {
				return up.lang
			}
			return ""
		}
		return ws.defaultAdminLang
	}
	var lang sql.NullString
	var err error
	if userID != "" {
		err = s.reader().QueryRowContext(ctx, `SELECT json_extract(value, '$.language') FROM user_preferences WHERE user_id=?`, userID).Scan(&lang)
	} else {
		err = s.reader().QueryRowContext(ctx, `SELECT json_extract(up.value, '$.language') FROM user_preferences up JOIN users u ON u.id = up.user_id WHERE u.role='admin' AND u.disabled=0 ORDER BY u.created_at ASC LIMIT 1`).Scan(&lang)
	}
	if err != nil {
		return ""
	}
	if lang.String == "en-US" || lang.String == "zh-CN" {
		return lang.String
	}
	return ""
}

// forBackend returns a shallow copy scoped to backend id.
// Invariant: all shared synchronization and mutable state fields on Server (applyMu, snapshotMu,
// libraryLocks, lifecycle, bindings, streams, geo, geoUpdating, geoState, cipher, auth, metrics,
// rollup, db, readDB, scriptSlots, logNotify, trafficNotify) MUST remain pointer or channel types so
// shallow-copying never duplicates locks.
func (s *Server) forBackend(id string) *Server {
	scoped := *s
	scoped.instance = id
	if locks := s.libraryLocks; locks != nil {
		index := maphash.String(locks.seed, id) % uint64(len(locks.guards))
		scoped.applyMu = &locks.guards[index]
	}
	return &scoped
}

func (s *Server) instanceID() string {
	if s.instance == "" {
		return "primary"
	}
	return s.instance
}

func (s *Server) libraryKey(name string) string { return name + ":" + s.instanceID() }

func (s *Server) getKV(k string, dest any) error {
	if s.wsCache != nil && s.dbWriteSeq != nil {
		switch k {
		case "panel-generation":
			if ws, err := s.currentWorkspace(); err == nil {
				if ws.generationErr != nil {
					return ws.generationErr
				}
				if out, ok := dest.(*string); ok {
					*out = ws.generation
					return nil
				}
			}
		case "trusted-hosts":
			if ws, err := s.currentWorkspace(); err == nil {
				if ws.trustedHostsErr != nil {
					return ws.trustedHostsErr
				}
				if out, ok := dest.(*[]string); ok {
					*out = append([]string(nil), ws.trustedHosts...)
					return nil
				}
			}
		}
	}
	var raw []byte
	if err := s.reader().QueryRow(`SELECT value FROM kv WHERE k=?`, k).Scan(&raw); err != nil {
		return err
	}
	return json.Unmarshal(raw, dest)
}

func (s *Server) acceptsPanelRequest(request *http.Request) bool {
	origins := s.cfg.PublicOrigins
	if len(origins) == 0 && s.cfg.PublicOrigin != nil {
		origins = []*url.URL{s.cfg.PublicOrigin}
	}
	trustedHTTPS := s.auth != nil && s.auth.IsSecureRequest(request)
	return security.AcceptsPanelRequestWithOptions(request, origins, trustedHTTPS)
}

func key() string {
	var raw [24]byte
	if _, err := rand.Read(raw[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(raw[:])
}

func stamp() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000000000Z") }

func ptr[T any](value *T) (out T) {
	if value != nil {
		return *value
	}
	return out
}

func obj(value any) object  { result, _ := value.(map[string]any); return result }
func array(value any) []any { result, _ := value.([]any); return result }
func text(value any) string { result, _ := value.(string); return result }
