package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strings"
	"sync/atomic"
	"time"

	"github.com/emersion/go-webdav"

	"hoprism/internal/contract"
	"hoprism/internal/platform/httpclient"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/netutil"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

func (s *Server) ownsDAVFile(name string) bool {
	if suffix, ok := strings.CutPrefix(name, "hoprism-"+s.instanceID()+"-"); ok {
		return davSuffix.MatchString(suffix)
	}
	suffix, ok := strings.CutPrefix(name, "hoprism-")
	return s.instanceID() == "primary" && ok && davSuffix.MatchString(suffix)
}

func (s *Server) davSettings() (contract.WebdavSettings, error) {
	var config contract.WebdavSettings
	err := s.getKV("webdav", &config)
	if errors.Is(err, sql.ErrNoRows) {
		return config, nil
	}
	if err != nil {
		return config, err
	}
	if config.Password != nil && *config.Password != "" && s.cipher != nil {
		plain, decErr := s.cipher.DecryptString(*config.Password)
		if decErr != nil {
			return config, decErr
		}
		config.Password = &plain
	}
	return config, nil
}

func (s *Server) ReadWebdav(w http.ResponseWriter, r *http.Request) {
	config, err := s.davSettings()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取 WebDAV 设置失败", "Failed to load WebDAV settings.", err)
		return
	}
	config.Password = nil
	problem.WriteJSON(w, http.StatusOK, config)
}

type davStatusKey struct{}

type davTransport struct{ base http.RoundTripper }
type limitedReadCloser struct {
	io.Reader
	io.Closer
}

func (transport davTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	reply, err := transport.base.RoundTrip(r)
	if err == nil {
		if status, ok := r.Context().Value(davStatusKey{}).(*atomic.Int64); ok && status != nil {
			status.Store(int64(reply.StatusCode))
		}
		reply.Body = limitedReadCloser{io.LimitReader(reply.Body, maxInput+1), reply.Body}
	}
	return reply, err
}

func (s *Server) remoteClient(w http.ResponseWriter, r *http.Request, config *contract.WebdavSettings) (*webdav.Client, bool) {
	var trusted, allowed []string
	err := s.withRequestCommit(r.Context(), func() error {
		if config == nil || ptr(config.Password) == "" {
			saved, err := s.davSettings()
			if err != nil {
				return problem.NewLocalizedError("WEBDAV_READ_FAILED", "", "无法获取 WebDAV 设置", "Failed to load WebDAV settings.")
			}
			if config == nil {
				config = &saved
			} else if config.Url == saved.Url && config.Username == saved.Username {
				config.Password = saved.Password
			}
		}
		var err error
		trusted, allowed, err = s.sourcePolicy()
		return err
	})
	if err != nil {
		problem.WriteErr(w, r, http.StatusInternalServerError, err)
		return nil, false
	}
	client, err := s.davClient(*config, trusted, allowed)
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return nil, false
	}
	return client, true
}

func (s *Server) davClient(config contract.WebdavSettings, trusted, allowed []string) (*webdav.Client, error) {
	if !netutil.ValidHTTPURL(config.Url) || config.Username == "" || ptr(config.Password) == "" {
		return nil, problem.NewLocalizedError("WEBDAV_NOT_CONFIGURED", "", "请先配置 WebDAV", "Configure WebDAV settings first.")
	}
	ep, _ := url.Parse(config.Url)
	if ep.ForceQuery || ep.RawQuery != "" {
		return nil, problem.NewLocalizedError("WEBDAV_INVALID_URL", "url", "请填写 WebDAV 目录地址，不含查询参数", "Enter a WebDAV directory URL without query parameters.")
	}
	if ep.Scheme != "https" && !hasTrustedHost(trusted, ep.Hostname()) {
		return nil, problem.NewLocalizedError("WEBDAV_HTTPS_REQUIRED", "url", "公网 WebDAV 必须使用 HTTPS；私有 HTTP 需显式信任主机", "Public WebDAV requires HTTPS; private HTTP requires trusting the host first.")
	}
	transport := subscription.NewSourceTransport(trusted, subscription.FetchOptions{
		FakeIPHosts: allowed,
		Network:     s.sourceNetwork,
	})
	client := httpclient.NewWithTransport(20*time.Second, davTransport{transport}, func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	})
	return webdav.NewClient(webdav.HTTPClientWithBasicAuth(client, config.Username, ptr(config.Password)), strings.TrimRight(config.Url, "/")+"/")
}

func (s *Server) SaveWebdav(w http.ResponseWriter, r *http.Request) {
	var config contract.WebdavSettings
	if !problem.DecodeJSON(w, r, &config, maxInput) {
		return
	}
	client, ok := s.remoteClient(w, r, &config)
	if !ok {
		return
	}
	var lastStatus atomic.Int64
	checkCtx := context.WithValue(r.Context(), davStatusKey{}, &lastStatus)
	if _, err := client.ReadDir(checkCtx, "", false); err != nil {
		redacted := logging.RedactError(err)
		logging.Logger().Warn("WebDAV connection check failed", "host", subscription.SourceHost(config.Url), "error", redacted)
		if code := int(lastStatus.Load()); code != 0 {
			switch code {
			case http.StatusUnauthorized, http.StatusForbidden:
				problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "WEBDAV_AUTH_FAILED", "WebDAV 认证失败，请检查用户名和密码", "WebDAV authentication failed; check username and password.")
			case http.StatusNotFound:
				problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "WEBDAV_PATH_NOT_FOUND", "WebDAV 目录不存在，请确认地址路径正确", "WebDAV directory was not found; verify the URL path.")
			default:
				problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "WEBDAV_CONNECT_FAILED", "WebDAV 连接失败，请检查地址、凭据和网络连通性", "WebDAV connection failed; check URL, credentials, and network reachability.")
			}
			return
		}
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "WEBDAV_CONNECT_FAILED", "WebDAV 连接失败，请检查地址、凭据和网络连通性", "WebDAV connection failed; check URL, credentials, and network reachability.")
		return
	}
	if s.cipher != nil {
		sealed, encErr := s.cipher.EncryptString(*config.Password)
		if encErr != nil {
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法加密 WebDAV 凭据", "Failed to encrypt WebDAV credentials.", encErr)
			return
		}
		config.Password = &sealed
	}
	raw, _ := json.Marshal(config)
	if err := s.withRequestCommit(r.Context(), func() error {
		if _, dbErr := s.db.Exec(`INSERT OR REPLACE INTO kv VALUES('webdav',?)`, raw); dbErr != nil {
			return dbErr
		}
		s.recordAudit(r, "webdav.save", "", subscription.SourceHost(config.Url), "ok", "{}")
		return nil
	}); err != nil {
		if errors.Is(err, errGenerationChanged) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		problem.WriteCoded(w, r, http.StatusInternalServerError, "WEBDAV_SAVE_FAILED", "无法保存 WebDAV 设置", "Failed to save WebDAV settings.")
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) ClearWebdav(w http.ResponseWriter, r *http.Request) {
	if _, err := s.db.ExecContext(r.Context(), `DELETE FROM kv WHERE k='webdav'`); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法清空 WebDAV 设置", "Failed to clear WebDAV settings.", err)
		return
	}
	s.recordAudit(r, "webdav.clear", "", "webdav", "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) RemoteBackups(w http.ResponseWriter, r *http.Request, backend string, _ contract.RemoteBackupsParams) {
	s = s.forBackend(backend)
	client, ok := s.remoteClient(w, r, nil)
	if !ok {
		return
	}
	items, err := client.ReadDir(r.Context(), "", false)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusBadGateway, "读取 WebDAV 记录失败", "Failed to list WebDAV backups.", err)
		return
	}
	info := []contract.BackupInfo{}
	for _, entry := range items {
		name := path.Base(entry.Path)
		if !entry.IsDir && s.ownsDAVFile(name) {
			info = append(info, contract.BackupInfo{Id: name, Time: entry.ModTime.UTC().Format(time.RFC3339), Size: int(entry.Size)})
		}
	}
	sort.Slice(info, func(left, right int) bool { return info[left].Time > info[right].Time })
	problem.WriteJSON(w, http.StatusOK, info)
}

func (s *Server) UploadBackup(w http.ResponseWriter, r *http.Request, backend string, _ contract.UploadBackupParams) {
	s = s.forBackend(backend)
	client, ok := s.remoteClient(w, r, nil)
	if !ok {
		return
	}
	var archive contract.Archive
	var archiveErr error
	archiveErr = s.withDBCommitLock(requestGeneration(r.Context()), backend, headerPtr(r, "X-Hoprism-Source"), true, func() error {
		archive, archiveErr = s.archive()
		return archiveErr
	})
	if problem.IsConflict(archiveErr) {
		problem.WriteErr(w, r, http.StatusConflict, archiveErr)
		return
	}
	if archiveErr != nil {
		problem.WriteCoded(w, r, http.StatusInternalServerError, "BACKUP_READ_FAILED", "备份读取失败", "Failed to prepare backup archive.")
		return
	}
	raw, err := json.Marshal(archive)
	if err != nil || len(raw) > maxInput {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, errBackupSize)
		return
	}
	name := "hoprism-" + s.instanceID() + "-" + key() + ".json"
	output, err := client.Create(r.Context(), name)
	if err == nil {
		_, err = io.Copy(output, bytes.NewReader(raw))
		err = errors.Join(err, output.Close())
	}
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusBadGateway, "上传 WebDAV 备份失败", "Failed to upload backup to WebDAV.", err)
		return
	}
	problem.WriteJSON(w, http.StatusCreated, contract.BackupInfo{Id: name, Time: stamp(), Size: len(raw)})
}

func (s *Server) remoteObject(w http.ResponseWriter, r *http.Request, id string) (*webdav.Client, bool) {
	if !s.ownsDAVFile(id) {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_BACKUP_NAME", "无效备份名称", "Invalid backup file name.")
		return nil, false
	}
	client, ok := s.remoteClient(w, r, nil)
	if !ok {
		return nil, false
	}
	file, err := client.Stat(r.Context(), id)
	if err != nil || file.IsDir || file.Size > maxInput {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "WEBDAV_INVALID_BACKUP", "不是可恢复的面板备份文件", "Not a restorable panel backup file.")
		return nil, false
	}
	return client, true
}

func (s *Server) DeleteRemote(w http.ResponseWriter, r *http.Request, backend, id string, _ contract.DeleteRemoteParams) {
	s = s.forBackend(backend)
	client, ok := s.remoteObject(w, r, id)
	if !ok {
		return
	}
	if err := s.withRequestCommit(r.Context(), func() error { return nil }); err != nil {
		problem.WriteErr(w, r, http.StatusConflict, err)
		return
	}
	if err := client.RemoveAll(r.Context(), id, nil); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusBadGateway, "删除 WebDAV 备份失败", "Failed to delete WebDAV backup.", err)
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) RestoreRemote(w http.ResponseWriter, r *http.Request, backend, id string, _ contract.RestoreRemoteParams) {
	s = s.forBackend(backend)
	client, ok := s.remoteObject(w, r, id)
	if !ok {
		return
	}
	source, err := client.Open(r.Context(), id)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusBadGateway, "读取 WebDAV 备份失败", "Failed to download WebDAV backup.", err)
		return
	}
	defer func() { _ = source.Close() }()
	raw, err := io.ReadAll(io.LimitReader(source, maxInput+1))
	var archive contract.Archive
	if err != nil || len(raw) > maxInput || json.Unmarshal(raw, &archive) != nil {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "INVALID_BACKUP_ARCHIVE", "无效的面板备份", "Invalid panel backup archive.")
		return
	}
	s.applyMu.Lock()
	defer s.applyMu.Unlock()
	if err := s.restoreArchive(r.Context(), archive); err != nil {
		if errors.Is(err, errGenerationChanged) || errors.Is(err, problem.ErrSourceChanged) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}
