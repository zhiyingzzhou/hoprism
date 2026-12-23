package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"image"

	// Register GIF, JPEG, and PNG decoders for group icon dimension inspection.
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/platform/problem"
)

const (
	groupIconLimit  = 32 << 10
	groupIconPrefix = "/api/group-icons/"
)

var groupIconDigestPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

func groupIconDigest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func groupIconType(data []byte) string {
	if len(data) == 0 || len(data) > groupIconLimit {
		return ""
	}
	mediaType := http.DetectContentType(data)
	switch mediaType {
	case "image/png", "image/gif", "image/jpeg":
		if _, _, err := image.DecodeConfig(bytes.NewReader(data)); err == nil {
			return mediaType
		}
	case "image/webp":
		if len(data) >= 20 && int64(binary.LittleEndian.Uint32(data[4:8]))+8 == int64(len(data)) {
			switch string(data[12:16]) {
			case "VP8 ", "VP8L", "VP8X":
				if size := binary.LittleEndian.Uint32(data[16:20]); size > 0 && int64(size) <= int64(len(data)-20) {
					return mediaType
				}
			}
		}
	default:
		var svg struct {
			XMLName xml.Name `xml:"svg"`
		}
		if xml.Unmarshal(data, &svg) == nil && (svg.XMLName.Space == "" || svg.XMLName.Space == "http://www.w3.org/2000/svg") {
			return "image/svg+xml"
		}
	}
	return ""
}

func (s *Server) GetGroupIcon(w http.ResponseWriter, r *http.Request, digest string) {
	if !groupIconDigestPattern.MatchString(digest) {
		problem.WriteCoded(w, r, http.StatusNotFound, "GROUP_ICON_NOT_FOUND", "未找到图标", "Group icon not found.")
		return
	}
	principal := requestPrincipal(r.Context())
	if principal != nil && !principal.IsAdmin() {
		var allowed bool
		err := s.reader().QueryRowContext(
			r.Context(),
			`SELECT EXISTS(
				SELECT 1 FROM user_preferences, json_tree(user_preferences.value, '$.proxyGroupIcons')
				WHERE user_preferences.user_id=? AND type='text' AND atom=?
			)`,
			principal.User.ID, groupIconPrefix+digest,
		).Scan(&allowed)
		if err != nil {
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取图标", "Failed to read group icon.", err)
			return
		}
		if !allowed {
			problem.WriteCoded(w, r, http.StatusNotFound, "GROUP_ICON_NOT_FOUND", "未找到图标", "Group icon not found.")
			return
		}
	}
	var data []byte
	var mediaType string
	err := s.reader().QueryRowContext(r.Context(), `SELECT media_type,data FROM group_icons WHERE digest=?`, digest).Scan(&mediaType, &data)
	if errors.Is(err, sql.ErrNoRows) {
		problem.WriteCoded(w, r, http.StatusNotFound, "GROUP_ICON_NOT_FOUND", "未找到图标", "Group icon not found.")
		return
	}
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取图标", "Failed to read group icon.", err)
		return
	}
	header := w.Header()
	header.Set("Content-Type", mediaType)
	header.Set("Cache-Control", "private, max-age=31536000, immutable")
	header.Set("ETag", `"`+digest+`"`)
	if mediaType == "image/svg+xml" {
		header.Set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
	}
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
}

type groupIconUpload struct {
	backend, group, mediaType string
	data                      []byte
}

func readGroupIconUpload(w http.ResponseWriter, r *http.Request) (contract.Preferences, *groupIconUpload, bool) {
	const editLimit = settingsLimit + (8 << 10)
	r.Body = http.MaxBytesReader(w, r.Body, editLimit+groupIconLimit)
	reader, err := r.MultipartReader()
	parts := make(map[string][]byte, 2)
	for err == nil {
		part, nextErr := reader.NextPart()
		if nextErr == io.EOF {
			break
		}
		if nextErr != nil {
			err = nextErr
			break
		}
		name := part.FormName()
		if _, duplicate := parts[name]; duplicate || (name != "file" && name != "edit") {
			problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_ICON_FORM", "图标表单只接受一张图片和一份编辑信息", "Icon form expects exactly one image and one edit payload.")
			return nil, nil, false
		}
		limit := int64(editLimit)
		if name == "file" {
			limit = groupIconLimit
		}
		parts[name], err = io.ReadAll(io.LimitReader(part, limit+1))
		if int64(len(parts[name])) > limit {
			err = &http.MaxBytesError{Limit: limit}
		}
	}
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			problem.WriteCoded(w, r, http.StatusRequestEntityTooLarge, "ICON_FORM_TOO_LARGE", "图标表单过大，图片上限为 32 KiB，偏好设置上限为 64 KiB", "Icon upload too large (max 32 KiB image, 64 KiB preferences).")
		} else {
			problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_ICON_FORM", "无法读取图标表单", "Failed to read icon upload form.")
		}
		return nil, nil, false
	}
	if len(parts) != 2 {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_ICON_FORM", "图标表单需要一张图片和一份编辑信息", "Icon form requires both an image file and an edit payload.")
		return nil, nil, false
	}
	var edit contract.GroupIconEdit
	decoder := json.NewDecoder(bytes.NewReader(parts["edit"]))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&edit) != nil || decoder.Decode(new(any)) != io.EOF || edit.Settings == nil {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_ICON_EDIT", "图标编辑信息必须包含 JSON 偏好设置", "Icon edit payload must contain a valid JSON preferences object.")
		return nil, nil, false
	}
	if strings.TrimSpace(edit.BackendId) == "" || strings.TrimSpace(edit.Group) == "" {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_ICON_TARGET", "请选择实例和策略组", "Select a backend instance and policy group.")
		return nil, nil, false
	}
	upload := &groupIconUpload{backend: edit.BackendId, group: edit.Group, data: parts["file"], mediaType: groupIconType(parts["file"])}
	if upload.mediaType == "" {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_ICON_IMAGE", "请选择有效的 PNG、JPEG、WebP、GIF 或 SVG 图标", "Choose a valid PNG, JPEG, WebP, GIF, or SVG icon image.")
		return nil, nil, false
	}
	return edit.Settings, upload, true
}

func (upload *groupIconUpload) store(ctx context.Context, tx *sql.Tx, settings string) (string, error) {
	digest := groupIconDigest(upload.data)
	_, err := tx.ExecContext(ctx, `INSERT INTO group_icons(digest,media_type,data) VALUES(?,?,?) ON CONFLICT(digest) DO NOTHING`, digest, upload.mediaType, upload.data)
	if err == nil {
		err = tx.QueryRowContext(ctx, `SELECT json_patch(?,json_object('proxyGroupIcons',json_object(?,json_object(?,?))))`,
			settings, upload.backend, upload.group, groupIconPrefix+digest).Scan(&settings)
	}
	return settings, err
}

type invalidIconSettings struct {
	loc *problem.LocalizedError
}

func (e invalidIconSettings) Error() string { return e.loc.Error() }
func (e invalidIconSettings) Unwrap() error { return e.loc }

func newInvalidIconSettings(code, zh, en string) invalidIconSettings {
	return invalidIconSettings{loc: &problem.LocalizedError{Code: code, Zh: zh, En: en}}
}

func validateGroupIconReferences(ctx context.Context, tx *sql.Tx, schema, settings string) error {
	invalidMapping := newInvalidIconSettings("INVALID_ICON_MAPPING", "策略组图标设置格式无效", "Invalid policy group icon settings format.")
	var doc struct {
		Icons json.RawMessage `json:"proxyGroupIcons"`
	}
	if err := json.Unmarshal([]byte(settings), &doc); err != nil {
		return invalidMapping
	}
	if len(doc.Icons) == 0 {
		return nil
	}
	var mappings map[string]map[string]string
	if err := json.Unmarshal(doc.Icons, &mappings); err != nil || mappings == nil {
		return invalidMapping
	}
	for _, groups := range mappings {
		if groups == nil {
			return invalidMapping
		}
		for group, source := range groups {
			if strings.TrimSpace(group) == "" {
				return newInvalidIconSettings("INVALID_ICON_TARGET", "请选择图标对应的策略组", "Specify a policy group for the icon.")
			}
			if digest, local := strings.CutPrefix(source, groupIconPrefix); local && groupIconDigestPattern.MatchString(digest) {
				continue
			}
			address, err := url.Parse(source)
			if err != nil || (address.Scheme != "https" && address.Scheme != "http") || address.Hostname() == "" || address.User != nil {
				return newInvalidIconSettings("INVALID_ICON_SOURCE", "请选择图片文件，或填写有效的 HTTP(S) 图标地址", "Choose an image file or provide a valid HTTP(S) icon URL.")
			}
		}
	}
	var unknownBackend, missingIcon bool
	err := tx.QueryRowContext(ctx, `SELECT
		EXISTS(SELECT key FROM json_each(?1,'$.proxyGroupIcons') EXCEPT SELECT id FROM `+schema+`.backends),
		EXISTS(SELECT atom FROM json_tree(?1,'$.proxyGroupIcons') WHERE type='text' AND substr(atom,1,length(?2))=?2
			EXCEPT SELECT ?2||digest FROM `+schema+`.group_icons)`, settings, groupIconPrefix).Scan(&unknownBackend, &missingIcon)
	switch {
	case err != nil:
		return err
	case missingIcon:
		return newInvalidIconSettings("MISSING_GROUP_ICON", "缺少上传的图标，请恢复面板完整备份或重新上传图片", "Uploaded group icon missing; restore a full snapshot or re-upload the image.")
	case unknownBackend:
		return newInvalidIconSettings("UNKNOWN_ICON_BACKEND", "图标对应的实例未绑定，请刷新实例列表", "Backend referenced by group icon is not bound; refresh backends list.")
	}
	return nil
}

func pruneGroupIcons(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM group_icons WHERE ?||digest NOT IN (
		SELECT atom FROM user_preferences,json_tree(user_preferences.value,'$.proxyGroupIcons') WHERE type='text'
	)`, groupIconPrefix)
	return err
}
