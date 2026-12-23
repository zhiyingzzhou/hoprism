// Package problem provides RFC 9457 Problem Details responses and strict JSON request decoding.
package problem

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"unicode/utf8"

	"hoprism/internal/contract"
	"hoprism/internal/platform/logging"
)

const mediaType = "application/problem+json"

// ErrSourceChanged indicates the target controller record changed or disappeared concurrently.
var ErrSourceChanged = ControllerIssueLocalized(
	contract.CoreSourceChanged,
	0,
	"后端来源已变更，请刷新后重试。",
	"Controller source changed; reload updated state and retry.",
)

// WriteJSON encodes a JSON payload with the given HTTP status code.
func WriteJSON(w http.ResponseWriter, status int, data any) {
	if status != http.StatusNoContent && data != nil {
		w.Header().Set("Content-Type", "application/json")
	}
	w.WriteHeader(status)
	if status != http.StatusNoContent && data != nil {
		_ = json.NewEncoder(w).Encode(data)
	}
}

// New builds a normalized RFC 9457 Problem value for the status, detail, and optional request.
func New(r *http.Request, status int, detail string) contract.Problem {
	title := http.StatusText(status)
	if title == "" {
		title = "Error"
	}
	p := contract.Problem{
		Type:   "about:blank",
		Title:  title,
		Status: status,
		Detail: detail,
	}
	if r != nil {
		if rid := logging.RequestID(r.Context()); rid != "" {
			p.Instance = &rid
		}
	}
	return p
}

// Write emits an RFC 9457 Problem Details response.
func Write(w http.ResponseWriter, r *http.Request, status int, detail string) {
	WriteProblem(w, r, status, New(r, status, detail))
}

// WriteField emits an RFC 9457 Problem Details response annotated with the failing input field.
func WriteField(w http.ResponseWriter, r *http.Request, status int, field, detail string) {
	p := New(r, status, detail)
	if field != "" {
		p.Field = &field
	}
	WriteProblem(w, r, status, p)
}

// WriteProblem normalizes missing RFC 9457 metadata fields and writes an application/problem+json response.
func WriteProblem(w http.ResponseWriter, r *http.Request, status int, p contract.Problem) {
	if p.Type == "" {
		p.Type = "about:blank"
	}
	p.Status = status
	if p.Title == "" {
		if title := http.StatusText(status); title != "" {
			p.Title = title
		} else {
			p.Title = "Error"
		}
	}
	if p.Instance == nil && r != nil {
		if rid := logging.RequestID(r.Context()); rid != "" {
			p.Instance = &rid
		}
	}
	w.Header().Set("Content-Type", mediaType)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(p)
}

// WriteError logs the redacted internal error and emits an RFC 9457 Problem response.
func WriteError(w http.ResponseWriter, r *http.Request, status int, detail string, err error) {
	if IsConflict(err) {
		WriteErr(w, r, http.StatusConflict, err)
		return
	}
	if err != nil {
		var rid, method, path string
		if r != nil {
			rid = logging.RequestID(r.Context())
			method = r.Method
			path = logging.RedactPath(r.URL.Path)
		}
		logging.Logger().Error("request failed",
			"request_id", rid,
			"method", method,
			"path", path,
			"status", status,
			"detail", detail,
			"error", logging.RedactError(err),
		)
	}
	Write(w, r, status, detail)
}

// HasBody checks optional request bodies, including HTTP/2 and chunked requests.
func HasBody(r *http.Request) bool {
	if r.Body == nil || r.Body == http.NoBody {
		return false
	}
	if r.ContentLength > 0 {
		return true
	}
	reader := bufio.NewReader(r.Body)
	_, err := reader.Peek(1)
	r.Body = struct {
		io.Reader
		io.Closer
	}{reader, r.Body}
	return err != io.EOF
}

func CheckLength(w http.ResponseWriter, r *http.Request, field, value string, limit int) bool {
	if utf8.RuneCountInString(value) <= limit {
		return true
	}
	WriteFieldCoded(w, r, http.StatusBadRequest, field, "VALUE_TOO_LONG", fmt.Sprintf("最多允许 %d 个字符", limit), fmt.Sprintf("Enter at most %d characters.", limit))
	return false
}

// DecodeJSON strictly decodes a single JSON object up to maxBytes, rejecting unknown fields or trailing data.
func DecodeJSON(w http.ResponseWriter, r *http.Request, dst any, maxBytes int64) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBytes))
	dec.DisallowUnknownFields()
	if dec.Decode(dst) != nil || dec.Decode(new(any)) != io.EOF {
		WriteCoded(w, r, http.StatusBadRequest, "INVALID_JSON", "无效或过大的 JSON 请求", "Invalid or oversized JSON request")
		return false
	}
	return true
}

// ControllerError carries a structured upstream controller Problem Details payload.
type ControllerError struct {
	Problem  contract.Problem
	EnDetail string
}

func (e *ControllerError) Error() string { return e.Problem.Detail }

// DetailFor returns the localized detail string for r.
func (e *ControllerError) DetailFor(r *http.Request) string {
	if e.EnDetail != "" {
		return Localized(r, e.Problem.Detail, e.EnDetail)
	}
	return e.Problem.Detail
}

// FieldIssue constructs a ControllerError annotated with a form field name.
func FieldIssue(field, detail string) error {
	var f *string
	if field != "" {
		f = &field
	}
	return &ControllerError{Problem: contract.Problem{
		Type:   "about:blank",
		Detail: detail,
		Field:  f,
	}}
}

// ControllerIssue constructs a ControllerError with a machine-readable ControllerFailure reason.
func ControllerIssue(reason contract.ControllerFailureReason, status int, detail string) error {
	cf := &contract.ControllerFailure{Reason: reason}
	if status != 0 {
		cf.Status = &status
	}
	return &ControllerError{Problem: contract.Problem{
		Type:       "about:blank",
		Detail:     detail,
		Controller: cf,
	}}
}

// UpstreamStatus translates upstream auth or non-error codes into 502 Bad Gateway.
func UpstreamStatus(status int) int {
	if status == http.StatusUnauthorized || status < http.StatusBadRequest {
		return http.StatusBadGateway
	}
	return status
}

// ResponseIssue classifies non-2xx upstream controller HTTP responses into structured ControllerErrors.
func ResponseIssue(method, path string, status int, raw []byte) error {
	var payload struct {
		Message string
		Error   struct{ Code, Message string }
	}
	_ = json.Unmarshal(raw, &payload)
	single := method == http.MethodGet && ((strings.HasPrefix(path, "/proxies/") && strings.HasSuffix(path, "/delay")) ||
		(strings.HasPrefix(path, "/providers/proxies/") && strings.Count(path, "/") == 5 && strings.HasSuffix(path, "/healthcheck")))
	group := method == http.MethodGet && strings.HasPrefix(path, "/group/") && strings.HasSuffix(path, "/delay")
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return ControllerIssueLocalized(
			contract.CoreAuth,
			status,
			"控制器鉴权失败，请在后端设置中核对凭据。",
			"Controller authentication failed; check credentials in backend settings.",
		)
	case status == http.StatusNotFound:
		return ControllerIssueLocalized(
			contract.CoreNotFound,
			status,
			"控制器未找到该项目或不支持此操作（HTTP 404）。",
			"Controller item not found or operation unsupported (HTTP 404).",
		)
	case method == http.MethodPost && path == "/api/v1/nodes" && status == http.StatusConflict &&
		payload.Error.Code == "state_conflict" && strings.HasPrefix(payload.Error.Message, "An inline node named ") &&
		strings.HasSuffix(payload.Error.Message, " already exists"):
		return ControllerIssueLocalized(
			contract.CoreHTTP,
			status,
			"同名内联节点已存在。可检查策略组过滤条件，确认该节点是否显示在运行列表中。",
			"An inline node with this name already exists. Check group filters to see whether it is listed.",
		)
	case single && status == http.StatusGatewayTimeout && strings.EqualFold(strings.TrimSpace(payload.Message), "timeout"):
		return ControllerIssueLocalized(
			contract.ProbeTimeout,
			status,
			"在设定时间内，节点未完成测速（HTTP 504）。",
			"Node latency probe timed out (HTTP 504).",
		)
	case single && status == http.StatusServiceUnavailable:
		return ControllerIssueLocalized(
			contract.ProbeFailed,
			status,
			"节点测速失败（HTTP 503）。内核没有返回延迟值，请检查节点 DNS、出口和测速地址。",
			"Node latency probe failed (HTTP 503). Check node DNS, egress, and probe URL.",
		)
	case group && status == http.StatusGatewayTimeout && payload.Message == "get delay: all proxies timeout":
		return ControllerIssueLocalized(
			contract.ProbeFailed,
			status,
			"整组没有测得延迟（HTTP 504）；内核没有区分每个节点失败的原因。",
			"All proxies in the group timed out (HTTP 504); the core did not report per-node failures.",
		)
	case method == http.MethodPost && path == "/upgrade":
		if zh, en := classifyUpgradeError(payload.Message); zh != "" {
			return ControllerIssueLocalized(contract.CoreHTTP, status, zh, en)
		}
		return ControllerIssueLocalized(
			contract.CoreHTTP,
			status,
			fmt.Sprintf("控制器返回 HTTP %d，本次操作未完成。", status),
			fmt.Sprintf("Controller returned HTTP %d; operation did not complete.", status),
		)
	default:
		return ControllerIssueLocalized(
			contract.CoreHTTP,
			status,
			fmt.Sprintf("控制器返回 HTTP %d，本次操作未完成。", status),
			fmt.Sprintf("Controller returned HTTP %d; operation did not complete.", status),
		)
	}
}

func classifyUpgradeError(message string) (string, string) {
	lower := strings.ToLower(strings.TrimSpace(message))
	if lower == "" {
		return "", ""
	}
	for _, token := range []string{"read-only file system", "permission denied", "operation not permitted", "access is denied", "text file busy"} {
		if strings.Contains(lower, token) {
			return "内核所在目录不可写或无替换权限（常见于只读 Docker 容器或受限环境），无法在线自升级；如使用容器部署，请通过更新内核镜像升级。",
				"The core binary path is read-only or lacks write permission (common in read-only containers). Update the container image instead."
		}
	}
	for _, token := range []string{"context deadline exceeded", "deadline exceeded", "i/o timeout", "timeout"} {
		if strings.Contains(lower, token) {
			return "内核请求更新源超时（常见于当前出站代理节点不可用或无法访问 GitHub），请切换可用节点或查看内核实时日志后重试。",
				"Core update source request timed out (often due to unreachable GitHub or failing outbound proxy). Switch proxy or check logs and retry."
		}
	}
	for _, token := range []string{"rate limit", "429"} {
		if strings.Contains(lower, token) {
			return "更新源（GitHub）触发频率限制，请稍后重试或切换出口节点。",
				"GitHub rate limit reached; try again later or switch egress node."
		}
	}
	for _, token := range []string{"eof", "connection refused", "connection reset", "no such host", "tls", "x509", "download", "get latest version", "403", "network is unreachable", "upstream unavailable"} {
		if strings.Contains(lower, token) {
			return "内核未能从更新源获取最新版本或下载安装包（网络不可达或代理节点连接失败），请检查出站节点与内核实时日志后重试。",
				"Core failed to fetch latest release or archive from the update source; verify outbound connectivity and core logs."
		}
	}
	for _, token := range []string{"gzip", "zip", "checksum", "corrupt", "invalid header", "decompress", "untar"} {
		if strings.Contains(lower, token) {
			return "下载的内核更新包不完整或校验失败，本次升级未生效，请稍后重试。",
				"Downloaded core archive is incomplete or failed verification; upgrade was not applied."
		}
	}
	for _, token := range []string{"not supported", "unsupported", "no release", "asset not found", "exec format", "unknown channel", "invalid channel"} {
		if strings.Contains(lower, token) {
			return "当前内核版本、架构或所选更新通道不支持在线升级。",
				"Current core version, architecture, or update channel does not support online upgrades."
		}
	}
	return "", ""
}

// WriteControllerError writes a ControllerError or plain error as RFC 9457 Problem Details.
func WriteControllerError(w http.ResponseWriter, r *http.Request, status int, err error) {
	var failure *ControllerError
	if errors.As(err, &failure) {
		if errors.Is(err, ErrSourceChanged) {
			status = http.StatusConflict
		}
		p := failure.Problem
		p.Detail = failure.DetailFor(r)
		WriteProblem(w, r, UpstreamStatus(status), p)
		return
	}
	var loc *LocalizedError
	if errors.As(err, &loc) {
		WriteFieldCoded(w, r, UpstreamStatus(status), loc.Field, loc.Code, loc.Zh, loc.En)
		return
	}
	Write(w, r, UpstreamStatus(status), logging.RedactError(err))
}
