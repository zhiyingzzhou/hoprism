package server

import (
	"archive/zip"
	"bytes"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"path"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"

	"hoprism/internal/contract"
	"hoprism/internal/platform/netutil"
	"hoprism/internal/platform/problem"
)

type vergeIndex struct {
	Current string      `yaml:"current,omitempty"`
	Items   []vergeItem `yaml:"items"`
}

type vergeItem struct {
	UID    string       `yaml:"uid"`
	Type   string       `yaml:"type"`
	File   string       `yaml:"file"`
	Name   string       `yaml:"name,omitempty"`
	Desc   *string      `yaml:"desc,omitempty"`
	URL    string       `yaml:"url,omitempty"`
	Option vergeOptions `yaml:"option,omitempty"`
}

type vergeOptions struct {
	UserAgent    *string `yaml:"user_agent,omitempty"`
	Timeout      *int    `yaml:"timeout_seconds,omitempty"`
	SystemProxy  *bool   `yaml:"with_proxy,omitempty"`
	CoreProxy    *bool   `yaml:"self_proxy,omitempty"`
	InvalidCerts *bool   `yaml:"danger_accept_invalid_certs,omitempty"`
	AutoUpdate   *bool   `yaml:"allow_auto_update,omitempty"`
	Interval     int     `yaml:"update_interval,omitempty"`
	Merge        string  `yaml:"merge,omitempty"`
	Script       string  `yaml:"script,omitempty"`
	Rules        string  `yaml:"rules,omitempty"`
	Proxies      string  `yaml:"proxies,omitempty"`
	Groups       string  `yaml:"groups,omitempty"`
}

type vergeFiles struct {
	files     map[string]*zip.File
	items     map[string]vergeItem
	remaining int
}

func readVergeIndex(data []byte) (vergeIndex, *vergeFiles, error) {
	var index vergeIndex
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(data) > maxInput || len(archive.File) > maxVergeFiles {
		return index, nil, problem.NewLocalizedError("VERGE_INVALID_ZIP", "", "不是可读取的 Verge ZIP 或文件数量超限", "Not a valid Verge ZIP archive or too many files.")
	}
	library := &vergeFiles{files: map[string]*zip.File{}, items: map[string]vergeItem{}, remaining: maxInput}
	var expanded uint64
	for _, file := range archive.File {
		name := strings.TrimSuffix(file.Name, "/")
		if !fs.ValidPath(name) || strings.ContainsAny(name, "\\:\x00") || (!file.Mode().IsRegular() && !file.Mode().IsDir()) || file.Flags&1 != 0 {
			return index, nil, problem.NewLocalizedError("VERGE_UNSAFE_ENTRY", "", "备份包含不支持的路径、链接或加密文件", "Backup contains unsupported paths, links, or encrypted files.")
		}
		if _, exists := library.files[name]; exists {
			return index, nil, problem.NewLocalizedError("VERGE_DUPLICATE_ENTRY", "", "备份中存在重名文件", "Backup contains duplicate file entries.")
		}
		if file.UncompressedSize64 > uint64(maxInput)-expanded {
			return index, nil, problem.NewLocalizedError("VERGE_ZIP_TOO_LARGE", "", "ZIP 解压后超过 8 MiB", "Extracted ZIP contents exceed 8 MiB.")
		}
		expanded += file.UncompressedSize64
		library.files[name] = file
	}
	manifest := library.files["profiles.yaml"]
	if manifest == nil || manifest.UncompressedSize64 > maxVergeIndex {
		return index, nil, problem.NewLocalizedError("VERGE_MISSING_INDEX", "", "缺少 profiles.yaml 或索引超过 1 MiB", "Missing profiles.yaml or index exceeds 1 MiB.")
	}
	raw, err := library.read("profiles.yaml")
	if err != nil {
		return index, nil, err
	}
	if err = yaml.Unmarshal([]byte(raw), &index); err != nil || index.Items == nil || len(index.Items) > maxVergeFiles {
		return index, nil, problem.NewLocalizedError("VERGE_INVALID_INDEX", "", "订阅索引格式无效", "Invalid profile index format.")
	}
	for _, item := range index.Items {
		if !profileID.MatchString(item.UID) || item.File == "" || path.Base(item.File) != item.File || !fs.ValidPath(item.File) || strings.ContainsAny(item.File, "\\:\x00") {
			return index, nil, problem.NewLocalizedError("VERGE_INVALID_ID", "", "订阅或扩展标识无效", "Invalid profile or enhancement identifier.")
		}
		if _, exists := library.items[item.UID]; exists {
			return index, nil, problem.NewLocalizedError("VERGE_DUPLICATE_ID", "", "订阅索引中存在重复标识", "Duplicate identifier in profile index.")
		}
		library.items[item.UID] = item
	}
	return index, library, nil
}

func (library *vergeFiles) read(name string) (string, error) {
	file := library.files[name]
	if file == nil || file.FileInfo().IsDir() {
		return "", problem.NewLocalizedError("VERGE_MISSING_FILE", "", "备份缺少索引引用的文件", "Backup is missing a file referenced by the index.")
	}
	if library.remaining < 0 || file.UncompressedSize64 > uint64(library.remaining) {
		return "", problem.NewLocalizedError("VERGE_EXPANDED_TOO_LARGE", "", "展开订阅及复用的扩展后超过 8 MiB", "Expanded profiles and reused enhancements exceed 8 MiB.")
	}
	reader, err := file.Open()
	if err != nil {
		return "", problem.NewLocalizedError("VERGE_FILE_UNREADABLE", "", "无法读取备份文件", "Failed to read backup archive file.")
	}
	defer func() { _ = reader.Close() }()
	raw, err := io.ReadAll(io.LimitReader(reader, file.FileInfo().Size()+1))
	if err != nil || uint64(len(raw)) != file.UncompressedSize64 || !utf8.Valid(raw) {
		return "", problem.NewLocalizedError("VERGE_INVALID_UTF8", "", "备份文本损坏或不是 UTF-8", "Backup file text is corrupted or not valid UTF-8.")
	}
	library.remaining -= len(raw)
	return string(raw), nil
}

func (library *vergeFiles) extension(uid, kind, fallback string) (string, error) {
	if uid == "" {
		if fallback == "" {
			return "", nil
		}
		if _, exists := library.items[fallback]; !exists {
			return "", nil
		}
		uid = fallback
	}
	item, exists := library.items[uid]
	if !exists || item.Type != kind {
		return "", problem.NewLocalizedError("VERGE_MISSING_EXTENSION", "", "备份缺少扩展文件", "Backup is missing an enhancement file.")
	}
	content, err := library.read("profiles/" + item.File)
	if (kind == "merge" && trivialMerge(content)) || (kind == "script" && trivialScript(content)) {
		return "", err
	}
	return content, err
}

func importVergeLibrary(data []byte) (contract.Archive, error) {
	archive := contract.Archive{
		Format:   vergeLibraryFormat,
		Profiles: map[string]contract.ProfileInput{},
		Settings: contract.Preferences{},
		State:    contract.State{Hops: []contract.Hop{}},
	}
	index, library, err := readVergeIndex(data)
	if err != nil {
		return archive, err
	}
	archive.State.Profile = index.Current
	if archive.Enhancements.Merge, err = library.extension("", "merge", "Merge"); err != nil {
		return archive, err
	}
	if _, _, err := parseOverrideMapping(archive.Enhancements.Merge, "override"); err != nil {
		return archive, problem.NewLocalizedError("INVALID_OVERRIDE_YAML", "override", "全局覆写文件（Merge）必须是 YAML 映射", "Global override file (Merge) must be a YAML mapping.")
	}
	if archive.Enhancements.Script, err = library.extension("", "script", "Script"); err != nil {
		return archive, err
	}
	order := []string{}
	for _, item := range index.Items {
		if item.Type != "local" && item.Type != "remote" {
			continue
		}
		if item.Type == "remote" && !netutil.ValidHTTPURL(item.URL) {
			return archive, problem.NewLocalizedError("VERGE_INVALID_URL", "", "备份中的远程订阅地址无效", "Backup contains an invalid remote subscription URL.")
		}
		content, err := library.read("profiles/" + item.File)
		if err != nil {
			return archive, err
		}
		if strings.TrimSpace(content) == "" {
			return archive, problem.NewLocalizedError("VERGE_EMPTY_PROFILE", "", "备份中的订阅文件为空", "Backup contains an empty profile file.")
		}
		options := item.Option
		input := contract.ProfileInput{
			Name:     item.Name,
			Desc:     item.Desc,
			Content:  content,
			Interval: options.Interval,
			Option: &contract.ProfileOptions{
				UserAgent:                options.UserAgent,
				TimeoutSeconds:           options.Timeout,
				WithProxy:                options.SystemProxy,
				SelfProxy:                options.CoreProxy,
				DangerAcceptInvalidCerts: options.InvalidCerts,
				AllowAutoUpdate:          options.AutoUpdate,
			},
		}
		if item.Type == "remote" {
			input.Url = item.URL
		}
		if options.Merge != "Merge" {
			input.Override, err = library.extension(options.Merge, "merge", "")
			if err != nil {
				return archive, err
			}
			if _, _, err := parseOverrideMapping(input.Override, "override"); err != nil {
				return archive, problem.NewLocalizedError("INVALID_OVERRIDE_YAML", "override", "订阅「"+item.Name+"」的覆写文件必须是 YAML 映射", "Override file for profile \""+item.Name+"\" must be a YAML mapping.")
			}
		}
		if options.Script != "Script" {
			code, err := library.extension(options.Script, "script", "")
			if err != nil {
				return archive, err
			}
			if code != "" {
				input.Script = &code
			}
		}
		sequences := map[string]contract.Sequence{}
		for _, entry := range []struct{ field, kind, uid, fallback string }{
			{"rules", "rules", options.Rules, "Rules"},
			{"proxies", "proxies", options.Proxies, "Proxies"},
			{"proxy-groups", "groups", options.Groups, "Groups"},
		} {
			content, err := library.extension(entry.uid, entry.kind, entry.fallback)
			if err != nil {
				return archive, err
			}
			if content == "" {
				continue
			}
			var sequence contract.Sequence
			if yaml.Unmarshal([]byte(content), &sequence) != nil {
				return archive, problem.NewLocalizedError("VERGE_INVALID_SEQUENCE", "", "规则、节点或策略组扩展格式无效", "Invalid rules, proxies, or groups enhancement format.")
			}
			if len(sequence.Prepend)+len(sequence.Append)+len(sequence.Delete) > 0 {
				sequences[entry.field] = sequence
			}
		}
		if len(sequences) > 0 {
			input.Sequences = &sequences
		}
		archive.Profiles[item.UID] = input
		order = append(order, item.UID)
	}
	if len(order) == 0 {
		return archive, problem.NewLocalizedError("VERGE_NO_PROFILES", "", "ZIP 中没有本地或远程订阅", "ZIP archive contains no local or remote profiles.")
	}
	archive.Settings["profileOrder"] = order
	return archive, validateArchive(archive)
}

func (s *Server) ImportVergeBackup(w http.ResponseWriter, r *http.Request, backend string, _ contract.ImportVergeBackupParams) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxInput))
	if err != nil {
		problem.WriteCoded(w, r, http.StatusRequestEntityTooLarge, "VERGE_UPLOAD_TOO_LARGE", "无法读取备份或文件超过 8 MiB", "Failed to read backup or file exceeds 8 MiB.")
		return
	}
	archive, err := importVergeLibrary(data)
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	s.forBackend(backend).saveImportedBackup(w, r, archive)
}

func desktopProfileText(content string) (string, error) {
	var config object
	if yaml.Unmarshal([]byte(content), &config) == nil && config != nil {
		for _, field := range []string{"proxies", "proxy-providers", "rules", "proxy-groups"} {
			if _, ok := config[field]; ok {
				return content, nil
			}
		}
	}
	nodes, err := parseNodes(content)
	if err != nil {
		return "", problem.NewLocalizedError("VERGE_CONVERT_FAILED", "", "订阅内容无法转换为桌面 YAML", "Unable to convert subscription content to desktop YAML.")
	}
	names := make([]string, 0, len(nodes))
	for _, node := range nodes {
		names = append(names, text(obj(node)["name"]))
	}
	if len(names) == 0 {
		return "", problem.NewLocalizedError("VERGE_NO_EXPORTABLE_NODES", "", "订阅没有可导出的节点", "Profile contains no exportable nodes.")
	}
	groupName := "PROXY"
	for slices.Contains(names, groupName) {
		groupName += "_"
	}
	raw, err := yaml.Marshal(object{
		"proxies":      nodes,
		"proxy-groups": []object{{"name": groupName, "type": "select", "proxies": names}},
		"rules":        []string{"MATCH," + groupName},
	})
	return string(raw), err
}

func exportVergeLibrary(archive contract.Archive) ([]byte, error) {
	if err := validateArchive(archive); err != nil {
		return nil, err
	}
	if len(archive.Profiles) == 0 {
		return nil, problem.NewLocalizedError("VERGE_NOTHING_TO_EXPORT", "", "没有可导出的订阅", "No profiles to export.")
	}
	files := map[string]string{}
	used := map[string]bool{"Merge": true, "Script": true, "Rules": true, "Proxies": true, "Groups": true}
	index := vergeIndex{Current: archive.State.Profile}
	for id := range archive.Profiles {
		if used[id] {
			return nil, problem.NewLocalizedError("VERGE_RESERVED_ID", "", "订阅标识与 Verge 保留标识冲突", "Profile ID conflicts with a reserved Verge identifier.")
		}
		used[id] = true
	}
	serial := 0
	addExtra := func(uid, kind, content string) string {
		if uid == "" {
			for {
				serial++
				uid = "E" + strconv.Itoa(serial)
				if !used[uid] {
					break
				}
			}
			used[uid] = true
		}
		suffix := ".yaml"
		if kind == "script" {
			suffix = ".js"
		}
		name := uid + suffix
		files["profiles/"+name] = content
		index.Items = append(index.Items, vergeItem{UID: uid, Type: kind, File: name})
		return uid
	}
	merge := archive.Enhancements.Merge
	if merge == "" {
		merge = "{}\n"
	}
	script := archive.Enhancements.Script
	if script == "" {
		script = vergeEmptyScript
	}
	addExtra("Merge", "merge", merge)
	addExtra("Script", "script", script)
	order := []string{}
	seen := map[string]bool{}
	addID := func(id string) {
		if _, ok := archive.Profiles[id]; ok && !seen[id] {
			order = append(order, id)
			seen[id] = true
		}
	}
	switch saved := archive.Settings["profileOrder"].(type) {
	case []any:
		for _, id := range saved {
			if value, ok := id.(string); ok {
				addID(value)
			}
		}
	case []string:
		for _, id := range saved {
			addID(id)
		}
	}
	for _, id := range slices.Sorted(maps.Keys(archive.Profiles)) {
		addID(id)
	}
	for _, id := range order {
		input := archive.Profiles[id]
		content, err := desktopProfileText(input.Content)
		if err != nil {
			return nil, err
		}
		name := id + ".yaml"
		files["profiles/"+name] = content
		kind := "local"
		if input.Url != "" {
			kind = "remote"
		}
		option := ptr(input.Option)
		options := vergeOptions{
			UserAgent: option.UserAgent, Timeout: option.TimeoutSeconds, SystemProxy: option.WithProxy,
			CoreProxy: option.SelfProxy, InvalidCerts: option.DangerAcceptInvalidCerts,
			AutoUpdate: option.AllowAutoUpdate, Interval: input.Interval,
		}
		if kind == "remote" && input.Interval == 0 && options.AutoUpdate == nil {
			enabled := false
			options.AutoUpdate = &enabled
		}
		merge := input.Override
		if strings.TrimSpace(merge) == "" {
			merge = "{}\n"
		}
		script := ptr(input.Script)
		if strings.TrimSpace(script) == "" {
			script = vergeEmptyScript
		}
		options.Merge = addExtra("", "merge", merge)
		options.Script = addExtra("", "script", script)
		for _, entry := range []struct {
			field, kind string
			uid         *string
		}{{"rules", "rules", &options.Rules}, {"proxies", "proxies", &options.Proxies}, {"proxy-groups", "groups", &options.Groups}} {
			sequence := ptr(input.Sequences)[entry.field]
			raw, err := yaml.Marshal(sequence)
			if err != nil {
				return nil, err
			}
			*entry.uid = addExtra("", entry.kind, string(raw))
		}
		index.Items = append(index.Items, vergeItem{UID: id, Name: input.Name, File: name, Desc: input.Desc, URL: input.Url, Type: kind, Option: options})
	}
	raw, err := yaml.Marshal(index)
	if err != nil {
		return nil, err
	}
	if len(raw) > maxVergeIndex {
		return nil, problem.NewLocalizedError("VERGE_INDEX_TOO_LARGE", "", "订阅索引超过 1 MiB", "Profile index exceeds 1 MiB.")
	}
	files["profiles.yaml"] = string(raw)
	var out bytes.Buffer
	zipper := zip.NewWriter(&out)
	total := 0
	for _, name := range slices.Sorted(maps.Keys(files)) {
		content := files[name]
		total += len(content)
		if total > maxInput {
			return nil, errBackupSize
		}
		entry, err := zipper.Create(name)
		if err != nil {
			return nil, err
		}
		if _, err = entry.Write([]byte(content)); err != nil {
			return nil, err
		}
	}
	if err = zipper.Close(); err != nil {
		return nil, err
	}
	if out.Len() > maxInput {
		return nil, errBackupSize
	}
	return out.Bytes(), nil
}

func (s *Server) ExportVergeBackup(w http.ResponseWriter, r *http.Request, backend, id string, _ contract.ExportVergeBackupParams) {
	archive, err := s.forBackend(backend).getArchive(id)
	if err != nil {
		problem.WriteCoded(w, r, http.StatusNotFound, "BACKUP_NOT_FOUND", "备份不存在", "Backup not found.")
		return
	}
	payload, err := exportVergeLibrary(archive)
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition", `attachment; filename="verge-profiles.zip"`)
	w.Header().Set("Content-Type", "application/zip")
	_, _ = w.Write(payload)
}
