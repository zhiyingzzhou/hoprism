package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/fastschema/qjs"
	"go.yaml.in/yaml/v3"

	"hoprism/internal/contract"
	"hoprism/internal/platform/jsbox"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/problem"
)

const (
	defaultProfileScript = "function main(config, profileName) {\n  return config;\n}\n"
	defaultGlobalScript  = "// Define main function (script entry)\n\n" + defaultProfileScript
	vergeEmptyScript     = "function main(config) { return config; }\n"
)

func trivialScript(script string) bool {
	switch strings.TrimSpace(script) {
	case "", strings.TrimSpace(defaultGlobalScript), strings.TrimSpace(defaultProfileScript), strings.TrimSpace(vergeEmptyScript):
		return true
	}
	return false
}

func trivialMerge(merge string) bool {
	value := strings.TrimSpace(merge)
	return value == "" || value == "{}"
}

var errScriptExecutionTimeout = problem.NewLocalizedError("SCRIPT_TIMEOUT", "script", "脚本执行超过 4 秒，已终止", "Script execution timed out after 4 seconds.")

func parseOverrideMapping(content, fieldName string) (configWithDNSPolicies, bool, error) {
	if strings.TrimSpace(content) == "" {
		return nil, false, nil
	}
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(content), &doc); err != nil {
		return nil, false, problem.NewLocalizedError("INVALID_OVERRIDE_YAML", fieldName, "覆写必须是 YAML 映射", "Override must be a YAML mapping.")
	}
	if doc.Kind == 0 || len(doc.Content) == 0 {
		return nil, false, nil
	}
	root := doc.Content[0]
	if root.Kind == yaml.ScalarNode && root.Tag == "!!null" {
		return nil, false, nil
	}
	if root.Kind != yaml.MappingNode {
		return nil, false, problem.NewLocalizedError("INVALID_OVERRIDE_YAML", fieldName, "覆写必须是 YAML 映射", "Override must be a YAML mapping.")
	}
	var patch configWithDNSPolicies
	if err := root.Decode(&patch); err != nil || patch == nil {
		return nil, false, problem.NewLocalizedError("INVALID_OVERRIDE_YAML", fieldName, "覆写必须是 YAML 映射", "Override must be a YAML mapping.")
	}
	return patch, true, nil
}

func mergeProfileYAML(config object, content string) error {
	patch, ok, err := parseOverrideMapping(content, "override")
	if err != nil {
		return err
	}
	if ok {
		mergeObjects(config, object(patch))
	}
	return nil
}

func enhanceProfilePooled(ctx context.Context, pool *jsbox.Pool, scriptSlots chan struct{}, config object, name string, trace *[]contract.ScriptEntry, levels ...contract.Enhancements) (object, error) {
	for index, level := range levels {
		if err := mergeProfileYAML(config, level.Merge); err != nil {
			return nil, err
		}
		if !trivialScript(level.Script) {
			var err error
			var output *[]contract.ScriptEntry
			if index == 0 {
				output = trace
			}
			config, err = runProfileScriptPooled(ctx, pool, scriptSlots, config, name, level.Script, output)
			if err != nil {
				return nil, err
			}
		}
	}
	return config, nil
}

var lazyScriptSections = [...]string{"proxies", "proxy-groups", "rules", "rule-providers", "proxy-providers"}

func runProfileScript(ctx context.Context, scriptSlots chan struct{}, config object, name, script string, trace *[]contract.ScriptEntry) (object, error) {
	return runProfileScriptPooled(ctx, nil, scriptSlots, config, name, script, trace)
}

func runProfileScriptPooled(ctx context.Context, pool *jsbox.Pool, scriptSlots chan struct{}, config object, name, script string, trace *[]contract.ScriptEntry) (object, error) {
	if len(script) > 128<<10 {
		return nil, problem.NewLocalizedError("SCRIPT_TOO_LARGE", "script", "脚本超过 128 KiB", "Script exceeds the 128 KiB size limit.")
	}
	heavy := make(map[string]any, len(lazyScriptSections))
	light := make(object, len(config))
	heavyKeys := make([]string, 0, len(lazyScriptSections))
	for k, v := range config {
		isHeavy := false
		for _, lk := range lazyScriptSections {
			if k == lk {
				isHeavy = true
				break
			}
		}
		if isHeavy {
			heavy[k] = v
			heavyKeys = append(heavyKeys, k)
		} else {
			light[k] = v
		}
	}
	baseJSON, err := json.Marshal(light)
	if err != nil {
		return nil, problem.NewLocalizedError("SCRIPT_INPUT_INVALID", "script", "配置无法序列化", "The configuration could not be serialized.")
	}
	heavyKeysJSON, _ := json.Marshal(heavyKeys)

	var raw string
	errScriptDiscard := errors.New("discard pooled runtime")
	err = jsbox.RunPooled(ctx, pool, jsbox.Options{
		Slots:            scriptSlots,
		StartupTimeout:   30 * time.Second,
		ExecutionTimeout: 4 * time.Second,
		MemoryLimit:      24 << 20,
		MaxStackSize:     1 << 20,
		InitError:        problem.NewLocalizedError("SCRIPT_INIT_FAILED", "script", "无法初始化脚本运行时", "Unable to initialize the script runtime."),
		TimeoutError:     errScriptExecutionTimeout,
		PanicError:       problem.NewLocalizedError("SCRIPT_FAILED", "script", "脚本未完成执行", "Script execution did not complete."),
	}, func(rt *qjs.Runtime) error {
		qctx := rt.Context()
		global := qctx.Global()

		// Install per-call lazy section loader so untouched heavy arrays/maps never cross the WASM boundary.
		var loadErr error
		qctx.SetFunc("__hoprismLoad", func(this *qjs.This) (*qjs.Value, error) {
			args := this.Args()
			if len(args) == 0 {
				return this.Context().NewString("null"), nil
			}
			secKey := args[0].String()
			secVal, ok := heavy[secKey]
			if !ok {
				return this.Context().NewString("null"), nil
			}
			encoded, mErr := json.Marshal(secVal)
			if mErr != nil {
				loadErr = mErr
				return nil, mErr
			}
			return this.Context().NewString(string(encoded)), nil
		})
		defer func() {
			if cleanupVal, cErr := rt.Eval("cleanup.js", qjs.Code("delete globalThis.__hoprismLoad;")); cErr == nil && cleanupVal != nil {
				cleanupVal.Free()
			}
		}()

		const harness = `globalThis.__hoprismRun = function(source, baseRaw, heavyKeysRaw, name) {
  const beforeGlobals = Object.getOwnPropertyNames(globalThis).length;
  const entries = [];
  const stringify = JSON.stringify;
  const append = Function.call.bind(Array.prototype.push);
  const logger = Object.freeze(Object.fromEntries(['log','info','warn','error','debug','table'].map(level => [level, (...args) => {
    if (entries.length < 100) append(entries, { level, message: args.map(item => typeof item === 'string' ? item : (stringify(item, null, 2) ?? String(item))).join(' ').slice(0, 1024) });
  }])));
  const base = JSON.parse(baseRaw);
  const heavyKeys = JSON.parse(heavyKeysRaw);
  const lazySet = new Set(heavyKeys);
  const loaded = Object.create(null);
  const deleted = new Set();
  const touched = new Set();
  const loadSection = globalThis.__hoprismLoad;
  function materialize(k) {
    if (Object.prototype.hasOwnProperty.call(loaded, k)) return loaded[k];
    if (!lazySet.has(k) || deleted.has(k)) return undefined;
    const val = JSON.parse(loadSection(k));
    loaded[k] = val;
    touched.add(k);
    return val;
  }
  const proxy = new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && lazySet.has(prop)) {
        if (deleted.has(prop)) return undefined;
        return materialize(prop);
      }
      return Reflect.get(target, prop, receiver);
    },
    set(target, prop, value, receiver) {
      if (typeof prop === 'string' && lazySet.has(prop)) {
        deleted.delete(prop);
        loaded[prop] = value;
        touched.add(prop);
        return true;
      }
      return Reflect.set(target, prop, value, receiver);
    },
    has(target, prop) {
      if (typeof prop === 'string' && lazySet.has(prop)) return !deleted.has(prop);
      return Reflect.has(target, prop);
    },
    deleteProperty(target, prop) {
      if (typeof prop === 'string' && lazySet.has(prop)) {
        deleted.add(prop);
        delete loaded[prop];
        touched.add(prop);
        return true;
      }
      return Reflect.deleteProperty(target, prop);
    },
    ownKeys(target) {
      const keys = Reflect.ownKeys(target);
      const seen = new Set(keys);
      for (const k of heavyKeys) {
        if (!deleted.has(k) && !seen.has(k)) keys.push(k);
      }
      return keys;
    },
    getOwnPropertyDescriptor(target, prop) {
      if (typeof prop === 'string' && lazySet.has(prop)) {
        if (deleted.has(prop)) return undefined;
        return { value: materialize(prop), writable: true, enumerable: true, configurable: true };
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    }
  });
  const run = new Function('config', 'profileName', 'console', source);
  const result = run(proxy, name, logger);
  const afterGlobals = Object.getOwnPropertyNames(globalThis).length;
  const polluted = afterGlobals !== beforeGlobals;
  if (result === proxy) {
    const out = Object.create(null);
    for (const k of Reflect.ownKeys(base)) {
      if (typeof k === 'string') out[k] = base[k];
    }
    const omitted = [];
    for (const k of heavyKeys) {
      if (deleted.has(k)) continue;
      if (touched.has(k)) out[k] = loaded[k];
      else omitted.push(k);
    }
    return stringify({ sameRoot: true, config: out, omitted, entries, polluted });
  }
  return stringify({ sameRoot: false, config: result, entries, polluted });
};`
		runFn := global.GetPropertyStr("__hoprismRun")
		if !runFn.IsFunction() {
			runFn.Free()
			initVal, initErr := rt.Eval("harness.js", qjs.Code(harness))
			if initErr != nil {
				return problem.NewLocalizedError("SCRIPT_INIT_FAILED", "script", "无法初始化脚本运行时", "Unable to initialize the script runtime.")
			}
			initVal.Free()
			runFn = global.GetPropertyStr("__hoprismRun")
		}
		defer runFn.Free()

		srcArg := qctx.NewString(script + "\n;return main(config,profileName)")
		baseArg := qctx.NewString(string(baseJSON))
		keysArg := qctx.NewString(string(heavyKeysJSON))
		nameArg := qctx.NewString(name)
		defer srcArg.Free()
		defer baseArg.Free()
		defer keysArg.Free()
		defer nameArg.Free()

		value, evalErr := qctx.Invoke(runFn, global, srcArg, baseArg, keysArg, nameArg)
		if loadErr != nil {
			return problem.NewLocalizedError("SCRIPT_INPUT_INVALID", "script", "配置无法序列化", "The configuration could not be serialized.")
		}
		if evalErr != nil {
			return problem.NewLocalizedError("SCRIPT_EVAL_FAILED", "script", "脚本执行失败：请检查 main(config, profileName) 及返回值", "Script evaluation failed; check main(config, profileName) and its return value.")
		}
		defer value.Free()
		raw = value.String()
		// Discard pooled runtime if the script touched globalThis properties.
		if strings.HasSuffix(raw, `"polluted":true}`) {
			return errScriptDiscard
		}
		return nil
	})
	if errors.Is(err, errScriptDiscard) {
		err = nil
	}
	if err != nil {
		return nil, err
	}
	var reply struct {
		SameRoot bool
		Config   configWithDNSPolicies
		Omitted  []string
		Entries  []contract.ScriptEntry
		Polluted bool
	}
	if len(raw) > maxInput || json.Unmarshal([]byte(raw), &reply) != nil || reply.Config == nil || len(reply.Entries) > 100 {
		return nil, problem.NewLocalizedError("SCRIPT_INVALID_RETURN", "script", "脚本必须返回配置对象", "Script must return a configuration object.")
	}
	if reply.SameRoot {
		for _, k := range reply.Omitted {
			if orig, ok := heavy[k]; ok {
				reply.Config[k] = orig
			}
		}
	}
	if trace != nil {
		for i, entry := range reply.Entries {
			switch entry.Level {
			case "log", "info", "warn", "error", "debug", "table":
			default:
				return nil, problem.NewLocalizedError("SCRIPT_INVALID_LOG", "script", "无效的日志级别", "Invalid console level.")
			}
			if len(entry.Message) > 1024 {
				reply.Entries[i].Message = strings.ToValidUTF8(entry.Message[:1024], "")
			}
		}
		*trace = reply.Entries
	}
	return object(reply.Config), nil
}

func (s *Server) ScriptConsole(w http.ResponseWriter, r *http.Request, backend string, _ contract.ScriptConsoleParams) {
	var raw []byte
	err := s.reader().QueryRow(`SELECT COALESCE(json_extract(summary,'$.console'),'[]') FROM profiles WHERE backend=? AND id=?`, backend, s.state(backend).Profile).Scan(&raw)
	entries := []contract.ScriptEntry{}
	if (err != nil && !errors.Is(err, sql.ErrNoRows)) || (err == nil && json.Unmarshal(raw, &entries) != nil) {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取脚本输出", "Failed to read script console logs.", err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	problem.WriteJSON(w, http.StatusOK, entries)
}

func (s *Server) enhancements() (contract.Enhancements, error) {
	var result contract.Enhancements
	err := s.getKV(s.libraryKey("profile-enhancements"), &result)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return result, err
}

func (s *Server) ReadEnhancements(w http.ResponseWriter, r *http.Request, backend string, _ contract.ReadEnhancementsParams) {
	saved, err := s.forBackend(backend).enhancements()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取扩展配置失败", "Failed to read enhancements configuration.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, saved)
}

func (s *Server) SaveEnhancements(w http.ResponseWriter, r *http.Request, backend string, _ contract.SaveEnhancementsParams) {
	s = s.forBackend(backend)
	var input contract.Enhancements
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}

	ctx, cancel := profileRequestContext(w, r)
	defer cancel()
	if err := s.saveEnhancements(ctx, input); err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) saveEnhancements(ctx context.Context, input contract.Enhancements) error {
	var archive contract.Archive
	err := s.withRequestCommit(ctx, func() error {
		var readErr error
		archive, readErr = s.archive()
		return readErr
	})
	if problem.IsConflict(err) {
		return err
	}
	if err != nil {
		return problem.NewLocalizedError("ARCHIVE_READ_FAILED", "", "无法读取原配置", "Failed to read existing configuration.")
	}
	if archive.Enhancements.Merge == input.Merge && archive.Enhancements.Script == input.Script {
		return nil
	}
	input.UnifiedDelay = archive.Enhancements.UnifiedDelay
	if len(archive.Profiles) == 0 {
		if _, err := enhanceProfilePooled(ctx, s.jsPool, s.scriptSlots, object{}, "", nil, input); err != nil {
			return err
		}
	}
	archive.Enhancements = input
	if err = s.stageArchive(ctx, archive, true); err != nil {
		return err
	}
	if err = s.withRequestCommit(ctx, func() error { return s.autoBackup(time.Now(), true) }); err != nil {
		logging.Logger().Error("change-triggered backup failed", "error", logging.RedactError(err))
	}
	return nil
}

func (s *Server) RuleHints(w http.ResponseWriter, r *http.Request, backend, id string, _ contract.RuleHintsParams) {
	config, err := s.forBackend(backend).config(id)
	if err != nil {
		problem.WriteCoded(w, r, http.StatusNotFound, "PROFILE_NOT_FOUND", "订阅配置不存在", "Profile configuration not found.")
		return
	}
	names := func(field string) []string {
		return append([]string{}, slices.Sorted(maps.Keys(obj(config[field])))...)
	}
	hints := contract.RuleHints{
		Groups:         []string{},
		RuleSets:       names("rule-providers"),
		SubRules:       names("sub-rules"),
		ProxyProviders: names("proxy-providers"),
	}
	for _, entry := range array(config["proxy-groups"]) {
		if name := text(obj(entry)["name"]); name != "" {
			hints.Groups = append(hints.Groups, name)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	problem.WriteJSON(w, http.StatusOK, hints)
}

func versionedText(content string) contract.ProfileDocument {
	digest := sha256.Sum256([]byte(content))
	return contract.ProfileDocument{Text: content, Revision: hex.EncodeToString(digest[:])}
}

func (s *Server) editableDocument(kind, id string) (contract.ProfileDocument, func(context.Context, string) error, error) {
	switch {
	case kind == "profile":
		profile, err := s.profileInput(id)
		if err != nil {
			return contract.ProfileDocument{}, nil, err
		}
		return versionedText(profile.Content), func(ctx context.Context, content string) error {
			if strings.TrimSpace(content) == "" {
				return problem.NewLocalizedError("PROFILE_EMPTY", "text", "订阅文件不能为空", "Profile content cannot be empty.")
			}
			profile.Content = content
			return s.editProfile(ctx, id, profile, false)
		}, nil
	case kind == "global" && (id == "merge" || id == "script"):
		enhancements, err := s.enhancements()
		if err != nil {
			return contract.ProfileDocument{}, nil, err
		}
		content := enhancements.Merge
		if content == "" {
			content = "{}\n"
		}
		if id == "script" {
			content = enhancements.Script
			if content == "" {
				content = defaultGlobalScript
			}
		}
		return versionedText(content), func(ctx context.Context, next string) error {
			if id == "merge" {
				enhancements.Merge = next
			} else {
				enhancements.Script = next
			}
			return s.saveEnhancements(ctx, enhancements)
		}, nil
	default:
		return contract.ProfileDocument{}, nil, sql.ErrNoRows
	}
}

func (s *Server) ReadDocument(w http.ResponseWriter, r *http.Request, backend, kind, id string, _ contract.ReadDocumentParams) {
	s = s.forBackend(backend)
	w.Header().Set("Cache-Control", "no-store")

	document, _, err := s.editableDocument(kind, id)
	if err != nil {
		documentFailure(w, r, err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, document)
}

func documentFailure(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, sql.ErrNoRows) {
		problem.WriteCoded(w, r, http.StatusNotFound, "DOCUMENT_NOT_FOUND", "文件不存在", "Document not found.")
		return
	}
	problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
}

func (s *Server) SaveDocument(w http.ResponseWriter, r *http.Request, backend, kind, id string, _ contract.SaveDocumentParams) {
	s = s.forBackend(backend)
	w.Header().Set("Cache-Control", "no-store")
	var input contract.ProfileDocument
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}

	var current contract.ProfileDocument
	var save func(context.Context, string) error
	read := func() error {
		var err error
		current, save, err = s.editableDocument(kind, id)
		return err
	}
	err := s.withRequestCommit(r.Context(), read)
	if err != nil {
		documentFailure(w, r, err)
		return
	}
	if current.Revision != input.Revision && current.Text != input.Text {
		problem.WriteCoded(w, r, http.StatusConflict, "DOCUMENT_CONFLICT", "文件已在别处更改；未覆盖服务器或本地修改，请重新打开并合并", "Document modified elsewhere; reopen and merge changes to avoid overwriting.")
		return
	}
	if current.Text != input.Text {
		ctx, cancel := profileRequestContext(w, r)
		defer cancel()
		if err = save(ctx, input.Text); err != nil {
			documentFailure(w, r, err)
			return
		}
		err = s.withRequestCommit(r.Context(), read)
		if err != nil {
			documentFailure(w, r, err)
			return
		}
	}
	problem.WriteJSON(w, http.StatusOK, current)
}
