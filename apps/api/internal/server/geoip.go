package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/geoip"
	"hoprism/internal/platform/httpclient"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/netutil"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

const (
	geoIPMetaKey        = "geoip-meta"
	maxGeoIPUploadBytes = 8 << 20
	geoIPFetchTimeout   = 45 * time.Second
)

var errGeoIPTooLarge = problem.NewLocalizedError("GEOIP_TOO_LARGE", "", "编译后的 GeoIP 数据库超过大小限制", "Compiled GeoIP database exceeds the maximum allowed size.")

type geoRuntimeState struct {
	mu        sync.RWMutex
	source    string
	sizeBytes int64
	sha256Hex string
	updatedAt string
	ipv4URL   string
	ipv6URL   string
}

type storedGeoIPMeta struct {
	Source    string `json:"source"`
	UpdatedAt string `json:"updatedAt,omitempty"`
	IPv4URL   string `json:"ipv4Url,omitempty"`
	IPv6URL   string `json:"ipv6Url,omitempty"`
}

func newGeoRuntimeState() *geoRuntimeState {
	sizeBytes, sha256Hex := geoip.EmbeddedMeta()
	return &geoRuntimeState{
		source:    "embedded",
		sizeBytes: sizeBytes,
		sha256Hex: sha256Hex,
	}
}

func auditErrorJSON(err error, redact bool) string {
	msg := ""
	if err != nil {
		if redact {
			msg = logging.RedactError(err)
		} else {
			msg = err.Error()
		}
	}
	raw, _ := json.Marshal(map[string]string{"error": msg})
	return string(raw)
}

func (s *Server) geoIPFilePath() string {
	return filepath.Join(s.cfg.DataDir, "geoip", "country.bin.gz")
}

func (s *Server) loadPersistedGeoIP() {
	if s == nil || s.geo == nil || s.geoState == nil {
		return
	}
	if s.loadSQLiteGeoIP() {
		return
	}
	s.migrateLegacyDiskGeoIP()
}

func (s *Server) loadSQLiteGeoIP() bool {
	if s.db == nil {
		return false
	}
	var sha256Hex, updatedAt, ipv4URL, ipv6URL string
	var data []byte
	err := s.reader().QueryRow(`SELECT sha256,updated_at,ipv4_url,ipv6_url,data FROM geoip_custom WHERE id=1`).
		Scan(&sha256Hex, &updatedAt, &ipv4URL, &ipv6URL, &data)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			logging.Logger().Warn("failed to read custom geoip database from sqlite", "error", logging.RedactError(err))
		}
		return false
	}
	if len(data) == 0 || len(data) > maxGeoIPUploadBytes || geoip.SHA256Hex(data) != sha256Hex {
		logging.Logger().Warn("ignoring custom geoip database with mismatched digest")
		return false
	}
	db, err := geoip.LoadGzip(data)
	if err != nil {
		logging.Logger().Warn("ignoring invalid custom geoip database from sqlite", "error", logging.RedactError(err))
		return false
	}
	s.setCustomGeoState(db, data, sha256Hex, updatedAt, ipv4URL, ipv6URL)
	return true
}

func (s *Server) setCustomGeoState(db *geoip.DB, data []byte, sha256Hex, updatedAt, ipv4URL, ipv6URL string) {
	s.geo.ReplaceDB(db)
	s.geoState.mu.Lock()
	s.geoState.source = "custom"
	s.geoState.sizeBytes = int64(len(data))
	s.geoState.sha256Hex = sha256Hex
	s.geoState.updatedAt = updatedAt
	s.geoState.ipv4URL = ipv4URL
	s.geoState.ipv6URL = ipv6URL
	s.geoState.mu.Unlock()
}

func (s *Server) migrateLegacyDiskGeoIP() {
	path := s.geoIPFilePath()
	info, err := os.Stat(path)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			logging.Logger().Warn("failed to stat custom geoip database", "error", logging.RedactError(err))
		}
		return
	}
	if info.Size() > maxGeoIPUploadBytes {
		logging.Logger().Warn("ignoring oversized custom geoip database", "size", info.Size())
		return
	}
	data, err := os.ReadFile(path) // #nosec G304 -- fixed legacy filename under the configured data directory.
	if err != nil {
		logging.Logger().Warn("failed to read custom geoip database", "error", logging.RedactError(err))
		return
	}
	db, err := geoip.LoadGzip(data)
	if err != nil {
		logging.Logger().Warn("ignoring invalid custom geoip database", "error", logging.RedactError(err))
		return
	}
	var meta storedGeoIPMeta
	if kvErr := s.getKV(geoIPMetaKey, &meta); kvErr != nil && !errors.Is(kvErr, sql.ErrNoRows) {
		logging.Logger().Warn("failed to read geoip metadata", "error", logging.RedactError(kvErr))
	}
	updatedAt := strings.TrimSpace(meta.UpdatedAt)
	if updatedAt == "" {
		updatedAt = info.ModTime().UTC().Format(time.RFC3339)
	}
	sha256Hex := geoip.SHA256Hex(data)
	if s.db != nil {
		if err := s.persistCustomGeoIPToSQLite(sha256Hex, updatedAt, meta.IPv4URL, meta.IPv6URL, data); err == nil {
			_ = os.Remove(path)
		}
	}
	s.setCustomGeoState(db, data, sha256Hex, updatedAt, meta.IPv4URL, meta.IPv6URL)
}

func (s *Server) persistCustomGeoIPToSQLite(sha256Hex, updatedAt, ipv4URL, ipv6URL string, gzBytes []byte) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(`INSERT OR REPLACE INTO geoip_custom(id,sha256,updated_at,ipv4_url,ipv6_url,data) VALUES(1,?,?,?,?,?)`,
		sha256Hex, updatedAt, ipv4URL, ipv6URL, gzBytes); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM kv WHERE k=?`, geoIPMetaKey); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Server) reloadGeoIPAfterRestore() {
	if s == nil || s.geo == nil || s.geoState == nil {
		return
	}
	embedded, err := geoip.DefaultDB()
	if err == nil {
		sizeBytes, sha256Hex := geoip.EmbeddedMeta()
		s.geo.ReplaceDB(embedded)
		s.geoState.mu.Lock()
		s.geoState.source = "embedded"
		s.geoState.sizeBytes = sizeBytes
		s.geoState.sha256Hex = sha256Hex
		s.geoState.updatedAt = ""
		s.geoState.ipv4URL = ""
		s.geoState.ipv6URL = ""
		s.geoState.mu.Unlock()
	}
	// Remove any legacy disk custom DB so restored snapshots never mix old DB state with newer disk bytes.
	_ = os.Remove(s.geoIPFilePath())
	s.loadSQLiteGeoIP()
}

func (s *Server) currentGeoIPStatus() contract.GeoIPStatus {
	var stats geoip.DBStats
	if s.geo != nil {
		if db := s.geo.DB(); db != nil {
			stats = db.Stats()
		}
	}
	s.geoState.mu.RLock()
	source := s.geoState.source
	sizeBytes := s.geoState.sizeBytes
	sha256Hex := s.geoState.sha256Hex
	updatedAt := s.geoState.updatedAt
	ipv4URL := s.geoState.ipv4URL
	ipv6URL := s.geoState.ipv6URL
	s.geoState.mu.RUnlock()

	out := contract.GeoIPStatus{
		Source:         contract.GeoIPStatusSource(source),
		Countries:      stats.Countries,
		Ipv4Ranges:     stats.IPv4Ranges,
		Ipv6Ranges:     stats.IPv6Ranges,
		SizeBytes:      sizeBytes,
		Sha256:         sha256Hex,
		DefaultIpv4Url: geoip.DefaultIPv4URL,
		DefaultIpv6Url: geoip.DefaultIPv6URL,
	}
	if updatedAt != "" {
		out.UpdatedAt = &updatedAt
	}
	if ipv4URL != "" {
		out.Ipv4Url = &ipv4URL
	}
	if ipv6URL != "" {
		out.Ipv6Url = &ipv6URL
	}
	return out
}

func (s *Server) applyCustomGeoIP(db *geoip.DB, gzBytes []byte, ipv4URL, ipv6URL string) error {
	if len(gzBytes) > maxGeoIPUploadBytes {
		return errGeoIPTooLarge
	}
	updatedAt := time.Now().UTC().Format(time.RFC3339)
	sha256Hex := geoip.SHA256Hex(gzBytes)
	if err := s.persistCustomGeoIPToSQLite(sha256Hex, updatedAt, ipv4URL, ipv6URL, gzBytes); err != nil {
		return err
	}
	_ = os.Remove(s.geoIPFilePath())
	s.setCustomGeoState(db, gzBytes, sha256Hex, updatedAt, ipv4URL, ipv6URL)
	return nil
}

func (s *Server) validateGeoIPURL(raw, field string, trusted []string) error {
	if len(raw) > 2048 || !netutil.ValidHTTPURL(raw) {
		return problem.NewLocalizedError("INVALID_GEOIP_URL", field, "GeoIP 更新源必须是有效的 HTTP(S) URL，长度不超过 2048 且不含用户名或片段", "GeoIP feed URL must be a valid HTTP(S) URL (max 2048 chars) without credentials or fragments.")
	}
	parsed, _ := url.Parse(raw)
	if parsed.Scheme != "https" && !hasTrustedHost(trusted, parsed.Hostname()) {
		return problem.NewLocalizedError("GEOIP_HTTPS_REQUIRED", field, "公网 GeoIP 更新源必须使用 HTTPS；私有 HTTP 需在「后端管理 → 允许内网订阅源」中放行主机", "Public GeoIP feeds require HTTPS; allowlist private HTTP hosts in backend source settings.")
	}
	return nil
}

type boundedCountReader struct {
	r     io.Reader
	limit int64
	read  int64
}

func (b *boundedCountReader) Read(p []byte) (int, error) {
	if b.read >= b.limit {
		var extra [1]byte
		for {
			n, err := b.r.Read(extra[:])
			if n > 0 {
				return 0, problem.NewLocalizedError("GEOIP_CSV_TOO_LARGE", "", "GeoIP CSV 数据超过 32 MiB 限制", "GeoIP CSV payload exceeds the 32 MiB limit.")
			}
			if err != nil {
				return 0, err
			}
		}
	}
	remain := b.limit - b.read
	if int64(len(p)) > remain {
		p = p[:remain]
	}
	n, err := b.r.Read(p)
	b.read += int64(n)
	return n, err
}

func (s *Server) streamGeoIPCSV(ctx context.Context, rawURL string, trusted, fakeIP []string, consume func(io.Reader) error) (fetchErr, parseErr error) {
	if err := s.validateGeoIPURL(rawURL, "", trusted); err != nil {
		return err, nil
	}
	var effectiveTrusted []string
	if initialHost := subscription.SourceHost(rawURL); initialHost != "" && hasTrustedHost(trusted, initialHost) {
		effectiveTrusted = trusted
	}
	transport := subscription.NewSourceTransport(effectiveTrusted, subscription.FetchOptions{
		FakeIPHosts: fakeIP,
		Network:     s.sourceNetwork,
	})
	client := httpclient.NewWithTransport(geoIPFetchTimeout, transport, func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return problem.NewLocalizedError("GEOIP_TOO_MANY_REDIRECTS", "", "GeoIP 下载重定向次数过多", "Too many redirects while downloading GeoIP feed.")
		}
		prev := via[len(via)-1].URL
		if prev.Scheme == "https" && req.URL.Scheme != "https" {
			return problem.NewLocalizedError("GEOIP_UNSAFE_REDIRECT", "", "已阻止从 HTTPS 降级到不安全协议的重定向", "Blocked unsafe HTTPS downgrade redirect while downloading GeoIP feed.")
		}
		return s.validateGeoIPURL(req.URL.String(), "", effectiveTrusted)
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err, nil
	}
	req.Header.Set("User-Agent", "Hoprism-GeoIP/1.0")
	resp, err := client.Do(req)
	if err != nil {
		return err, nil
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return problem.NewLocalizedError("GEOIP_HTTP_ERROR", "", fmt.Sprintf("GeoIP 数据源返回 HTTP %d", resp.StatusCode), fmt.Sprintf("GeoIP feed returned HTTP %d.", resp.StatusCode)), nil
	}
	limited := &boundedCountReader{r: resp.Body, limit: geoip.MaxCSVBytes}
	if err := consume(limited); err != nil {
		var locErr *problem.LocalizedError
		if errors.Is(err, io.ErrUnexpectedEOF) || (errors.As(err, &locErr) && locErr.Code == "GEOIP_CSV_TOO_LARGE") {
			return err, nil
		}
		return nil, err
	}
	return nil, nil
}

func (s *Server) ReadGeoIPStatus(w http.ResponseWriter, r *http.Request) {
	problem.WriteJSON(w, http.StatusOK, s.currentGeoIPStatus())
}

func (s *Server) UpdateGeoIP(w http.ResponseWriter, r *http.Request) {
	var input contract.GeoIPUpdateInput
	if problem.HasBody(r) {
		if !problem.DecodeJSON(w, r, &input, 16<<10) {
			return
		}
	}

	var trusted, fakeIP []string
	if err := s.withRequestCommit(r.Context(), func() error {
		var err error
		trusted, fakeIP, err = s.sourcePolicy()
		return err
	}); err != nil {
		problem.WriteErr(w, r, http.StatusInternalServerError, err)
		return
	}

	customV4 := strings.TrimSpace(ptr(input.Ipv4Url))
	customV6 := strings.TrimSpace(ptr(input.Ipv6Url))
	fetchV4 := geoip.DefaultIPv4URL
	if customV4 != "" {
		fetchV4 = customV4
	}
	fetchV6 := geoip.DefaultIPv6URL
	if customV6 != "" {
		fetchV6 = customV6
	}
	if err := s.validateGeoIPURL(fetchV4, "ipv4Url", trusted); err != nil {
		problem.WriteErr(w, r, http.StatusBadRequest, err)
		return
	}
	if err := s.validateGeoIPURL(fetchV6, "ipv6Url", trusted); err != nil {
		problem.WriteErr(w, r, http.StatusBadRequest, err)
		return
	}

	if !s.geoUpdating.CompareAndSwap(false, true) {
		problem.WriteCoded(w, r, http.StatusConflict, "GEOIP_UPDATING", "GeoIP 数据库正在更新中，请稍候。", "GeoIP database update already in progress.")
		return
	}
	defer s.geoUpdating.Store(false)

	ctx, cancel := context.WithTimeout(r.Context(), geoIPFetchTimeout)
	defer cancel()

	builder := geoip.NewCSVBuilder()
	if fetchErr, parseErr := s.streamGeoIPCSV(ctx, fetchV4, trusted, fakeIP, builder.AddIPv4); fetchErr != nil {
		s.auditRequest(r, "geoip.update", "", subscription.SourceHost(fetchV4), "error", auditErrorJSON(fetchErr, true))
		problem.WriteLocalizedError(w, r, http.StatusBadGateway, "下载 GeoIP 更新源失败", "Failed to download GeoIP update feed.", fetchErr)
		return
	} else if parseErr != nil {
		s.auditRequest(r, "geoip.update", "", subscription.SourceHost(fetchV4), "error", auditErrorJSON(parseErr, false))
		problem.WriteLocalizedError(w, r, http.StatusBadRequest, "解析 GeoIP CSV 数据失败", "Failed to parse GeoIP CSV feed.", parseErr)
		return
	}
	if fetchErr, parseErr := s.streamGeoIPCSV(ctx, fetchV6, trusted, fakeIP, builder.AddIPv6); fetchErr != nil {
		s.auditRequest(r, "geoip.update", "", subscription.SourceHost(fetchV6), "error", auditErrorJSON(fetchErr, true))
		problem.WriteLocalizedError(w, r, http.StatusBadGateway, "下载 GeoIP 更新源失败", "Failed to download GeoIP update feed.", fetchErr)
		return
	} else if parseErr != nil {
		s.auditRequest(r, "geoip.update", "", subscription.SourceHost(fetchV6), "error", auditErrorJSON(parseErr, false))
		problem.WriteLocalizedError(w, r, http.StatusBadRequest, "解析 GeoIP CSV 数据失败", "Failed to parse GeoIP CSV feed.", parseErr)
		return
	}

	db, gzBytes, err := builder.Build()
	if err != nil {
		s.auditRequest(r, "geoip.update", "", subscription.SourceHost(fetchV4), "error", auditErrorJSON(err, false))
		problem.WriteLocalizedError(w, r, http.StatusBadRequest, "解析 GeoIP CSV 数据失败", "Failed to parse GeoIP CSV feed.", err)
		return
	}
	if len(gzBytes) > maxGeoIPUploadBytes {
		problem.WriteCoded(w, r, http.StatusBadRequest, "GEOIP_TOO_LARGE", "编译后的 GeoIP 数据库超过大小限制", "Compiled GeoIP database exceeds the maximum allowed size.")
		return
	}
	expectedGen := requestGeneration(r.Context())
	if err := s.withDBCommitLock(expectedGen, "", nil, false, func() error {
		return s.applyCustomGeoIP(db, gzBytes, customV4, customV6)
	}); err != nil {
		if errors.Is(err, errGenerationChanged) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		s.auditRequest(r, "geoip.update", "", subscription.SourceHost(fetchV4), "error", auditErrorJSON(err, true))
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "保存 GeoIP 数据库失败", "Failed to save GeoIP database.", err)
		return
	}

	status := s.currentGeoIPStatus()
	detail, _ := json.Marshal(map[string]any{
		"countries":  status.Countries,
		"ipv4Ranges": status.Ipv4Ranges,
		"ipv6Ranges": status.Ipv6Ranges,
		"sizeBytes":  status.SizeBytes,
	})
	s.auditRequest(r, "geoip.update", "", subscription.SourceHost(fetchV4), "ok", string(detail))
	problem.WriteJSON(w, http.StatusOK, status)
}

func (s *Server) UploadGeoIP(w http.ResponseWriter, r *http.Request) {
	if !s.geoUpdating.CompareAndSwap(false, true) {
		problem.WriteCoded(w, r, http.StatusConflict, "GEOIP_UPDATING", "GeoIP 数据库正在更新中，请稍候。", "GeoIP database update already in progress.")
		return
	}
	defer s.geoUpdating.Store(false)

	r.Body = http.MaxBytesReader(w, r.Body, maxGeoIPUploadBytes+(64<<10))
	file, header, err := r.FormFile("file")
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusBadRequest, "请上传有效的文件（最大 8 MiB）", "Upload a valid file (max 8 MiB).", err)
		return
	}
	defer func() { _ = file.Close() }()

	filename := "uploaded-geoip"
	if header != nil && strings.TrimSpace(header.Filename) != "" {
		clean := strings.Map(func(r rune) rune {
			if r < 0x20 || r == 0x7f {
				return -1
			}
			return r
		}, strings.TrimSpace(header.Filename))
		runes := []rune(clean)
		if len(runes) > 128 {
			clean = string(runes[:128])
		}
		if clean != "" {
			filename = clean
		}
	}

	raw, err := io.ReadAll(io.LimitReader(file, maxGeoIPUploadBytes+1))
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusBadRequest, "读取上传文件失败", "Failed to read uploaded file.", err)
		return
	}
	if len(raw) == 0 {
		problem.WriteCoded(w, r, http.StatusBadRequest, "GEOIP_EMPTY_FILE", "上传的 GeoIP 文件为空", "Uploaded GeoIP file is empty.")
		return
	}
	if len(raw) > maxGeoIPUploadBytes {
		problem.WriteCoded(w, r, http.StatusRequestEntityTooLarge, "GEOIP_FILE_TOO_LARGE", "GeoIP 数据库文件不能超过 8 MiB", "GeoIP database file exceeds 8 MiB.")
		return
	}

	db, gzBytes, err := geoip.LoadAuto(raw)
	if err != nil {
		s.auditRequest(r, "geoip.upload", "", filename, "error", auditErrorJSON(err, false))
		problem.WriteLocalizedError(w, r, http.StatusBadRequest, "无效的 HGEO 离线数据库文件（支持 .bin.gz 或 .bin）", "Invalid HGEO database file (.bin.gz or .bin).", err)
		return
	}
	if len(gzBytes) > maxGeoIPUploadBytes {
		problem.WriteCoded(w, r, http.StatusRequestEntityTooLarge, "GEOIP_FILE_TOO_LARGE", "GeoIP 数据库文件不能超过 8 MiB", "GeoIP database file exceeds 8 MiB.")
		return
	}

	if err := s.withRequestCommit(r.Context(), func() error { return s.applyCustomGeoIP(db, gzBytes, "", "") }); err != nil {
		if errors.Is(err, errGenerationChanged) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		s.auditRequest(r, "geoip.upload", "", filename, "error", auditErrorJSON(err, true))
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "保存 GeoIP 数据库失败", "Failed to save GeoIP database.", err)
		return
	}

	status := s.currentGeoIPStatus()
	detail, _ := json.Marshal(map[string]any{
		"countries":  status.Countries,
		"ipv4Ranges": status.Ipv4Ranges,
		"ipv6Ranges": status.Ipv6Ranges,
		"sizeBytes":  status.SizeBytes,
	})
	s.auditRequest(r, "geoip.upload", "", filename, "ok", string(detail))
	problem.WriteJSON(w, http.StatusOK, status)
}

func (s *Server) ResetGeoIP(w http.ResponseWriter, r *http.Request) {
	if !s.geoUpdating.CompareAndSwap(false, true) {
		problem.WriteCoded(w, r, http.StatusConflict, "GEOIP_UPDATING", "GeoIP 数据库正在更新中，请稍候。", "GeoIP database update already in progress.")
		return
	}
	defer s.geoUpdating.Store(false)

	if err := os.Remove(s.geoIPFilePath()); err != nil && !errors.Is(err, os.ErrNotExist) {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "移除自定义 GeoIP 文件失败", "Failed to remove custom GeoIP file.", err)
		return
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "清除 GeoIP 元数据失败", "Failed to clear GeoIP metadata.", err)
		return
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(`DELETE FROM geoip_custom`); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "清除 GeoIP 元数据失败", "Failed to clear GeoIP metadata.", err)
		return
	}
	if _, err := tx.Exec(`DELETE FROM kv WHERE k=?`, geoIPMetaKey); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "清除 GeoIP 元数据失败", "Failed to clear GeoIP metadata.", err)
		return
	}
	if err := tx.Commit(); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "清除 GeoIP 元数据失败", "Failed to clear GeoIP metadata.", err)
		return
	}

	embedded, err := geoip.DefaultDB()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "加载内置 GeoIP 数据库失败", "Failed to load embedded GeoIP database.", err)
		return
	}
	sizeBytes, sha256Hex := geoip.EmbeddedMeta()
	s.geo.ReplaceDB(embedded)
	s.geoState.mu.Lock()
	s.geoState.source = "embedded"
	s.geoState.sizeBytes = sizeBytes
	s.geoState.sha256Hex = sha256Hex
	s.geoState.updatedAt = ""
	s.geoState.ipv4URL = ""
	s.geoState.ipv6URL = ""
	s.geoState.mu.Unlock()

	s.recordAudit(r, "geoip.reset", "", "embedded", "ok", "{}")
	problem.WriteJSON(w, http.StatusOK, s.currentGeoIPStatus())
}

func (s *Server) LookupGeoIP(w http.ResponseWriter, r *http.Request, params contract.LookupGeoIPParams) {
	ipText := strings.TrimSpace(params.Ip)
	addr, err := netip.ParseAddr(ipText)
	if err != nil {
		problem.WriteFieldCoded(w, r, http.StatusBadRequest, "ip", "INVALID_IP", "请输入有效的 IPv4 或 IPv6 地址", "Enter a valid IPv4 or IPv6 address.")
		return
	}
	country, public := s.geo.LookupIP(addr)
	res := contract.GeoIPLookupResult{
		Ip:     addr.Unmap().String(),
		Public: public,
	}
	if country != "" {
		res.Country = &country
	}
	problem.WriteJSON(w, http.StatusOK, res)
}
