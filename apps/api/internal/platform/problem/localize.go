package problem

import (
	"errors"
	"net/http"

	"golang.org/x/text/language"

	"hoprism/internal/contract"
	"hoprism/internal/platform/logging"
)

// LocalizedError carries bilingual user-facing error text along with optional machine-readable metadata.
type LocalizedError struct {
	Code  string
	Field string
	Zh    string
	En    string
}

func (e *LocalizedError) Error() string {
	if e.Zh != "" {
		return e.Zh
	}
	return e.En
}

// ForRequest returns the English or Chinese message matching the request's Accept-Language header.
func (e *LocalizedError) ForRequest(r *http.Request) string {
	return Localized(r, e.Zh, e.En)
}

// NewLocalizedError constructs an error carrying both Chinese and English messages plus optional code/field.
func NewLocalizedError(code, field, zh, en string) error {
	return &LocalizedError{Code: code, Field: field, Zh: zh, En: en}
}

// RequestLanguage resolves "en-US" or "zh-CN" from the request's Accept-Language header.
func RequestLanguage(r *http.Request) string {
	if r == nil {
		return "zh-CN"
	}
	tags, _, _ := language.ParseAcceptLanguage(r.Header.Get("Accept-Language"))
	for _, tag := range tags {
		base, _ := tag.Base()
		switch base.String() {
		case "en":
			return "en-US"
		case "zh":
			return "zh-CN"
		}
	}
	return "zh-CN"
}

// Localized selects en for English requests and zh otherwise.
func Localized(r *http.Request, zh, en string) string {
	if RequestLanguage(r) == "en-US" && en != "" {
		return en
	}
	if zh != "" {
		return zh
	}
	return en
}

// WriteCoded emits an RFC 9457 Problem response localized by Accept-Language with an optional error code.
func WriteCoded(w http.ResponseWriter, r *http.Request, status int, code, zh, en string) {
	p := New(r, status, Localized(r, zh, en))
	if code != "" {
		p.Code = &code
	}
	WriteProblem(w, r, status, p)
}

// WriteFieldCoded emits an RFC 9457 Problem response localized by Accept-Language with field and code metadata.
func WriteFieldCoded(w http.ResponseWriter, r *http.Request, status int, field, code, zh, en string) {
	p := New(r, status, Localized(r, zh, en))
	if field != "" {
		p.Field = &field
	}
	if code != "" {
		p.Code = &code
	}
	WriteProblem(w, r, status, p)
}

// IsConflict recognizes optimistic concurrency errors even when wrapped.
func IsConflict(err error) bool {
	var loc *LocalizedError
	return errors.Is(err, ErrSourceChanged) || errors.As(err, &loc) && (loc.Code == "GENERATION_CHANGED" || loc.Code == "PROFILE_CONFLICT")
}

// WriteLocalizedError logs the redacted internal error and emits a localized RFC 9457 Problem response.
func WriteLocalizedError(w http.ResponseWriter, r *http.Request, status int, zh, en string, err error) {
	WriteError(w, r, status, Localized(r, zh, en), err)
}

// WriteErr emits a LocalizedError directly if present, or falls back to status/redacted error text.
func WriteErr(w http.ResponseWriter, r *http.Request, status int, err error) {
	if IsConflict(err) {
		status = http.StatusConflict
	}
	var updated interface{ CurrentGeneration() string }
	if errors.As(err, &updated) {
		if gen := updated.CurrentGeneration(); gen != "" {
			w.Header().Set("X-Hoprism-Generation", gen)
		}
	}
	var loc *LocalizedError
	if errors.As(err, &loc) {
		WriteFieldCoded(w, r, status, loc.Field, loc.Code, loc.Zh, loc.En)
		return
	}
	var ce *ControllerError
	if errors.As(err, &ce) {
		WriteControllerError(w, r, status, ce)
		return
	}
	var pw interface {
		WriteProblem(http.ResponseWriter, *http.Request)
	}
	if errors.As(err, &pw) {
		pw.WriteProblem(w, r)
		return
	}
	WriteLocalizedError(w, r, status, "请求处理失败，请检查输入或查看服务日志。", "Request failed. Check your input or the service logs.", err)
}

// LocalizeFromError returns a bilingual string if err is a *LocalizedError, otherwise a redacted error string.
func LocalizeFromError(r *http.Request, err error) string {
	if err == nil {
		return ""
	}
	var loc *LocalizedError
	if errors.As(err, &loc) {
		return loc.ForRequest(r)
	}
	var ce *ControllerError
	if errors.As(err, &ce) {
		return ce.DetailFor(r)
	}
	return logging.RedactError(err)
}

// ControllerIssueLocalized builds a ControllerError with localized Chinese and English messages.
func ControllerIssueLocalized(reason contract.ControllerFailureReason, status int, zh, en string) error {
	cf := &contract.ControllerFailure{Reason: reason}
	if status != 0 {
		cf.Status = &status
	}
	return &ControllerError{
		Problem: contract.Problem{
			Type:       "about:blank",
			Detail:     zh,
			Controller: cf,
		},
		EnDetail: en,
	}
}

// FieldIssueLocalized builds a ControllerError annotated with field, code, and bilingual messages.
func FieldIssueLocalized(field, code, zh, en string) error {
	var f, c *string
	if field != "" {
		f = &field
	}
	if code != "" {
		c = &code
	}
	return &ControllerError{
		Problem: contract.Problem{
			Type:   "about:blank",
			Detail: zh,
			Field:  f,
			Code:   c,
		},
		EnDetail: en,
	}
}
