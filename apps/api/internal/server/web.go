package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	maxPanelMutableCacheFileBytes = 64 << 10
	maxPanelMutableCacheEntries   = 32
	maxPanelReadAllBytes          = 2 << 20
	maxPanelGunzipCacheEntries    = 8
	maxPanelGunzipCacheBytes      = 2 << 20

	bootSurfacePending      = "pending"
	bootSurfaceWorkspace    = "workspace"
	bootSurfaceFirstConnect = "first-connect"
	bootSurfaceAuthSetup    = "auth-setup"
	bootSurfaceAuthLocal    = "auth-local"

	bootManifestFile = "boot-surfaces.json"
	bootLangMarker   = `lang="zh-CN"`
	bootAttrMarker   = `data-boot-surface="pending"`
	bootOutlineStart = "<!--boot-outline:start-->"
	bootOutlineEnd   = "<!--boot-outline:end-->"
)

type bootHint struct {
	surface string
	lang    string
	private bool
}

type bootResolver func(*http.Request) bootHint

type bootManifest map[string]map[string]string

type cachedMutablePanelFile struct {
	stamp panelFileStamp
	etag  string
	data  []byte
}

type cachedEmbeddedPanelFile struct {
	size int64
	etag string
	data []byte
}

type cachedGunzipAsset struct {
	modTime time.Time
	size    int64
	plain   []byte
}

type cachedBootManifest struct {
	hasStamp  bool
	stamp     panelFileStamp
	immutable bool
	size      int64
	surfaces  bootManifest
}

type bootVariantKey struct {
	lang         string
	surface      string
	htmlHasStamp bool
	htmlStamp    panelFileStamp
	htmlSize     int64
	manHasStamp  bool
	manStamp     panelFileStamp
	manSize      int64
}

type cachedBootVariant struct {
	etag string
	data []byte
}

type panelAssetCache struct {
	mu               sync.RWMutex
	mutable          map[string]cachedMutablePanelFile
	embedded         map[string]cachedEmbeddedPanelFile
	gunzip           map[string]cachedGunzipAsset
	gunzipBytes      int
	mutableManifest  *cachedBootManifest
	embeddedManifest *cachedBootManifest
	variants         map[bootVariantKey]cachedBootVariant
}

func newPanelAssetCache() *panelAssetCache {
	return &panelAssetCache{
		mutable:  make(map[string]cachedMutablePanelFile, 16),
		embedded: make(map[string]cachedEmbeddedPanelFile, 16),
		gunzip:   make(map[string]cachedGunzipAsset, 8),
		variants: make(map[bootVariantKey]cachedBootVariant, 16),
	}
}

func (c *panelAssetCache) getEmbedded(name string, size int64) (cachedEmbeddedPanelFile, bool) {
	c.mu.RLock()
	entry, ok := c.embedded[name]
	c.mu.RUnlock()
	if !ok || entry.size != size {
		return cachedEmbeddedPanelFile{}, false
	}
	return entry, true
}

func (c *panelAssetCache) putEmbedded(name string, entry cachedEmbeddedPanelFile) {
	c.mu.Lock()
	if len(c.embedded) >= maxPanelMutableCacheEntries {
		clear(c.embedded)
	}
	c.embedded[name] = entry
	c.mu.Unlock()
}

func (c *panelAssetCache) getMutable(name string, stamp panelFileStamp) (cachedMutablePanelFile, bool) {
	c.mu.RLock()
	entry, ok := c.mutable[name]
	c.mu.RUnlock()
	if !ok || entry.stamp != stamp {
		return cachedMutablePanelFile{}, false
	}
	return entry, true
}

func (c *panelAssetCache) putMutable(name string, entry cachedMutablePanelFile) {
	c.mu.Lock()
	if len(c.mutable) >= maxPanelMutableCacheEntries {
		clear(c.mutable)
	}
	c.mutable[name] = entry
	c.mu.Unlock()
}

func (c *panelAssetCache) getGunzip(name string, info fs.FileInfo) ([]byte, bool) {
	c.mu.RLock()
	entry, ok := c.gunzip[name]
	c.mu.RUnlock()
	if !ok || !entry.modTime.Equal(info.ModTime()) || entry.size != info.Size() {
		return nil, false
	}
	return entry.plain, true
}

func (c *panelAssetCache) putGunzip(name string, info fs.FileInfo, plain []byte) {
	if len(plain) > maxPanelGunzipCacheBytes {
		return
	}
	c.mu.Lock()
	if len(c.gunzip) >= maxPanelGunzipCacheEntries || c.gunzipBytes+len(plain) > maxPanelGunzipCacheBytes {
		clear(c.gunzip)
		c.gunzipBytes = 0
	}
	if prev, exists := c.gunzip[name]; exists {
		c.gunzipBytes -= len(prev.plain)
	}
	c.gunzip[name] = cachedGunzipAsset{
		modTime: info.ModTime(),
		size:    info.Size(),
		plain:   plain,
	}
	c.gunzipBytes += len(plain)
	c.mu.Unlock()
}

func (c *panelAssetCache) getMutableManifest(stamp panelFileStamp) (cachedBootManifest, bool) {
	c.mu.RLock()
	entry := c.mutableManifest
	c.mu.RUnlock()
	if entry == nil || !entry.hasStamp || entry.stamp != stamp {
		return cachedBootManifest{}, false
	}
	return *entry, true
}

func (c *panelAssetCache) putMutableManifest(entry cachedBootManifest) {
	c.mu.Lock()
	c.mutableManifest = &entry
	c.mu.Unlock()
}

func (c *panelAssetCache) getEmbeddedManifest(size int64) (cachedBootManifest, bool) {
	c.mu.RLock()
	entry := c.embeddedManifest
	c.mu.RUnlock()
	if entry == nil || !entry.immutable || entry.size != size {
		return cachedBootManifest{}, false
	}
	return *entry, true
}

func (c *panelAssetCache) putEmbeddedManifest(entry cachedBootManifest) {
	c.mu.Lock()
	c.embeddedManifest = &entry
	c.mu.Unlock()
}

func (c *panelAssetCache) getVariant(key bootVariantKey) (cachedBootVariant, bool) {
	c.mu.RLock()
	entry, ok := c.variants[key]
	c.mu.RUnlock()
	return entry, ok
}

func (c *panelAssetCache) putVariant(key bootVariantKey, entry cachedBootVariant) {
	c.mu.Lock()
	if len(c.variants) >= maxPanelMutableCacheEntries {
		clear(c.variants)
	}
	c.variants[key] = entry
	c.mu.Unlock()
}

func loadBootManifest(files http.FileSystem, cache *panelAssetCache) (cachedBootManifest, bool) {
	file, err := files.Open(bootManifestFile)
	if err != nil {
		return cachedBootManifest{}, false
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxPanelReadAllBytes {
		return cachedBootManifest{}, false
	}
	stamp, hasStamp := panelStamp(info)
	immutable := !hasStamp && info.ModTime().IsZero() && info.Sys() == nil
	if hasStamp {
		if entry, hit := cache.getMutableManifest(stamp); hit {
			return entry, true
		}
	} else if immutable {
		if entry, hit := cache.getEmbeddedManifest(info.Size()); hit {
			return entry, true
		}
	}
	raw, readErr := io.ReadAll(io.LimitReader(file, maxPanelReadAllBytes+1))
	if readErr != nil || int64(len(raw)) > maxPanelReadAllBytes {
		return cachedBootManifest{}, false
	}
	var surfaces bootManifest
	if json.Unmarshal(raw, &surfaces) != nil || len(surfaces) == 0 {
		return cachedBootManifest{}, false
	}
	entry := cachedBootManifest{
		hasStamp:  hasStamp,
		stamp:     stamp,
		immutable: immutable,
		size:      info.Size(),
		surfaces:  surfaces,
	}
	if hasStamp && len(raw) <= maxPanelMutableCacheFileBytes {
		cache.putMutableManifest(entry)
	} else if immutable && len(raw) <= maxPanelMutableCacheFileBytes {
		cache.putEmbeddedManifest(entry)
	}
	return entry, true
}

func renderBootHTML(rawHTML []byte, lang, surface, markup string) ([]byte, bool) {
	startIdx := bytes.Index(rawHTML, []byte(bootOutlineStart))
	endIdx := bytes.Index(rawHTML, []byte(bootOutlineEnd))
	if startIdx < 0 || endIdx < startIdx {
		return nil, false
	}
	head := string(rawHTML[:startIdx])
	head = strings.Replace(head, bootLangMarker, `lang="`+lang+`"`, 1)
	head = strings.Replace(head, bootAttrMarker, `data-boot-surface="`+surface+`"`, 1)
	tail := rawHTML[endIdx+len(bootOutlineEnd):]
	out := make([]byte, 0, len(head)+len(markup)+len(tail))
	out = append(out, head...)
	out = append(out, markup...)
	out = append(out, tail...)
	return out, true
}

func sha256ETag(data []byte) string {
	sum := sha256.Sum256(data)
	return `"` + hex.EncodeToString(sum[:]) + `"`
}

func loadMutableOrEmbeddedFile(
	name string,
	file http.File,
	info fs.FileInfo,
	cache *panelAssetCache,
) (data []byte, etag string, hasStamp bool, stamp panelFileStamp, immutable bool, ok bool) {
	stamp, hasStamp = panelStamp(info)
	immutable = !hasStamp && info.ModTime().IsZero() && info.Sys() == nil
	if hasStamp {
		if entry, hit := cache.getMutable(name, stamp); hit {
			return entry.data, entry.etag, true, stamp, false, true
		}
	} else if immutable {
		if entry, hit := cache.getEmbedded(name, info.Size()); hit {
			return entry.data, entry.etag, false, panelFileStamp{}, true, true
		}
	}
	if info.Size() > maxPanelReadAllBytes {
		return nil, "", hasStamp, stamp, immutable, false
	}
	raw, readErr := io.ReadAll(io.LimitReader(file, maxPanelReadAllBytes+1))
	if readErr != nil || int64(len(raw)) > maxPanelReadAllBytes {
		return nil, "", hasStamp, stamp, immutable, false
	}
	etag = sha256ETag(raw)
	if hasStamp && len(raw) <= maxPanelMutableCacheFileBytes {
		cache.putMutable(name, cachedMutablePanelFile{
			stamp: stamp,
			etag:  etag,
			data:  raw,
		})
	} else if immutable && len(raw) <= maxPanelMutableCacheFileBytes {
		cache.putEmbedded(name, cachedEmbeddedPanelFile{
			size: info.Size(),
			etag: etag,
			data: raw,
		})
	}
	return raw, etag, hasStamp, stamp, immutable, true
}

func serveBootIndex(
	w http.ResponseWriter,
	r *http.Request,
	files http.FileSystem,
	cache *panelAssetCache,
	resolveBoot bootResolver,
	rawHTML []byte,
	rawETag string,
	htmlHasStamp bool,
	htmlStamp panelFileStamp,
	htmlImmutable bool,
	htmlSize int64,
) {
	hint := resolveBoot(r)
	if hint.private {
		w.Header().Set("Cache-Control", "no-cache, private")
		w.Header().Add("Vary", "Cookie")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	w.Header().Add("Vary", "Accept-Language")

	manifest, ok := loadBootManifest(files, cache)
	if !ok {
		w.Header().Set("ETag", rawETag)
		http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(rawHTML))
		return
	}

	lang := hint.lang
	if lang != "en-US" {
		lang = "zh-CN"
	}
	surface := hint.surface
	markup := manifest.surfaces[lang][surface]
	if markup == "" {
		surface = bootSurfacePending
		markup = manifest.surfaces[lang][surface]
	}
	if markup == "" {
		w.Header().Set("ETag", rawETag)
		http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(rawHTML))
		return
	}

	cacheable := (htmlHasStamp || htmlImmutable) && (manifest.hasStamp || manifest.immutable)
	key := bootVariantKey{
		lang:         lang,
		surface:      surface,
		htmlHasStamp: htmlHasStamp,
		htmlStamp:    htmlStamp,
		htmlSize:     htmlSize,
		manHasStamp:  manifest.hasStamp,
		manStamp:     manifest.stamp,
		manSize:      manifest.size,
	}
	if cacheable {
		if variant, hit := cache.getVariant(key); hit {
			w.Header().Set("ETag", variant.etag)
			http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(variant.data))
			return
		}
	}

	rendered, assembled := renderBootHTML(rawHTML, lang, surface, markup)
	if !assembled {
		w.Header().Set("ETag", rawETag)
		http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(rawHTML))
		return
	}
	etag := sha256ETag(rendered)
	if cacheable {
		cache.putVariant(key, cachedBootVariant{etag: etag, data: rendered})
	}
	w.Header().Set("ETag", etag)
	http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(rendered))
}

// PanelHandler mounts the API handler under /api and serves the static SPA assets from files.
// All routes receive strict CSP, referrer, framing, and nosniff security headers.
func PanelHandler(api http.Handler, files http.FileSystem) http.Handler {
	return panelHandlerWithBoot(api, files, nil)
}

var hashedAsset = regexp.MustCompile(`(?:^|/)(?:hoprism-[a-f0-9]{16}/|[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$)`)

func panelHandlerWithBoot(api http.Handler, files http.FileSystem, resolveBoot bootResolver) http.Handler {
	return panelHandlerWithOptions(api, files, resolveBoot, false)
}

type indexedAsset struct {
	contentType  string
	cacheControl string
	etag         string
	etagGZ       string
	plain        []byte
	gz           []byte
	varyEncoding bool
}

type indexedBootVariant struct {
	etag   string
	etagGZ string
	plain  []byte
	gz     []byte
}

func compressBestSpeed(data []byte) []byte {
	var buf bytes.Buffer
	zw, err := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	if err != nil {
		return nil
	}
	if _, err := zw.Write(data); err != nil {
		_ = zw.Close()
		return nil
	}
	if err := zw.Close(); err != nil {
		return nil
	}
	return buf.Bytes()
}

func buildImmutablePanelIndex(files http.FileSystem) (map[string]*indexedAsset, map[string]map[string]*indexedBootVariant, bool) {
	assets := make(map[string]*indexedAsset, 96)
	var rawIndex []byte
	var rawManifest []byte

	var walk func(dir string) bool
	walk = func(dir string) bool {
		f, err := files.Open(dir)
		if err != nil {
			return false
		}
		defer func() { _ = f.Close() }()
		entries, err := f.Readdir(-1)
		if err != nil {
			return false
		}
		for _, info := range entries {
			name := info.Name()
			full := name
			if dir != "." && dir != "" {
				full = dir + "/" + name
			}
			if info.IsDir() {
				if !walk(full) {
					return false
				}
				continue
			}
			if !info.Mode().IsRegular() || info.Size() > (16<<20) {
				continue
			}
			rf, rErr := files.Open(full)
			if rErr != nil {
				continue
			}
			data, readErr := io.ReadAll(io.LimitReader(rf, (16<<20)+1))
			_ = rf.Close()
			if readErr != nil || len(data) > (16<<20) {
				continue
			}
			if full == bootManifestFile {
				rawManifest = data
				continue
			}
			if full == "index.html" {
				rawIndex = data
			}
			isGZ := strings.HasSuffix(full, ".gz")
			logical := full
			if isGZ {
				logical = strings.TrimSuffix(full, ".gz")
			}
			ext := path.Ext(logical)
			isAsset := strings.HasPrefix(logical, "assets/") || (strings.Contains(logical, "/") && hashedAsset.MatchString(logical))
			entry := assets[logical]
			if entry == nil {
				ct := mime.TypeByExtension(ext)
				if ext == ".webmanifest" {
					ct = "application/manifest+json"
				}
				cc := "no-cache"
				if isAsset {
					cc = "public, max-age=31536000, immutable"
				}
				entry = &indexedAsset{
					contentType:  ct,
					cacheControl: cc,
					varyEncoding: isAsset && (ext == ".js" || ext == ".css" || ext == ".svg"),
				}
				assets[logical] = entry
			}
			if isGZ {
				entry.gz = data
				entry.etagGZ = sha256ETag(data)
			} else {
				entry.plain = data
				entry.etag = sha256ETag(data)
			}
		}
		return true
	}
	if !walk(".") || len(rawIndex) == 0 {
		return nil, nil, false
	}
	// Pre-compress small non-hashed HTML/JS/SW/CSS assets for zero-alloc gzip delivery.
	for logical, entry := range assets {
		if entry.gz == nil && len(entry.plain) >= 1024 && len(entry.plain) <= (2<<20) {
			ext := path.Ext(logical)
			if ext == ".html" || ext == ".js" || ext == ".css" || ext == ".svg" || ext == ".webmanifest" {
				if gz := compressBestSpeed(entry.plain); len(gz) > 0 && len(gz) < len(entry.plain) {
					entry.gz = gz
					entry.etagGZ = sha256ETag(gz)
					entry.varyEncoding = true
				}
			}
		}
	}
	var variants map[string]map[string]*indexedBootVariant
	if len(rawManifest) > 0 {
		var manifest bootManifest
		if json.Unmarshal(rawManifest, &manifest) == nil && len(manifest) > 0 {
			variants = make(map[string]map[string]*indexedBootVariant, len(manifest))
			for lang, surfaces := range manifest {
				langMap := make(map[string]*indexedBootVariant, len(surfaces))
				for surface, markup := range surfaces {
					if rendered, ok := renderBootHTML(rawIndex, lang, surface, markup); ok {
						v := &indexedBootVariant{
							etag:  sha256ETag(rendered),
							plain: rendered,
						}
						if gz := compressBestSpeed(rendered); len(gz) > 0 && len(gz) < len(rendered) {
							v.gz = gz
							v.etagGZ = v.etag
						}
						langMap[surface] = v
					}
				}
				variants[lang] = langMap
			}
		}
	}
	return assets, variants, true
}

func writeIndexedBytes(w http.ResponseWriter, r *http.Request, etag, contentType, cacheControl string, varyEncoding bool, encoding string, body []byte) {
	if cacheControl != "" {
		w.Header().Set("Cache-Control", cacheControl)
	}
	if varyEncoding {
		w.Header().Add("Vary", "Accept-Encoding")
	}
	if etag != "" {
		w.Header().Set("ETag", etag)
		if inm := r.Header.Get("If-None-Match"); inm != "" && inm == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	if contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}
	if encoding != "" {
		w.Header().Set("Content-Encoding", encoding)
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func panelHandlerWithOptions(api http.Handler, files http.FileSystem, resolveBoot bootResolver, immutable bool) http.Handler {
	if immutable {
		if assets, variants, ok := buildImmutablePanelIndex(files); ok {
			mux := http.NewServeMux()
			mux.Handle("/api", api)
			mux.Handle("/api/", api)
			mux.Handle("/metrics", api)
			mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet && r.Method != http.MethodHead {
					w.Header().Set("Allow", "GET, HEAD")
					http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
					return
				}
				name := strings.TrimPrefix(r.URL.Path, "/")
				if name == "" {
					name = "index.html"
				}
				if !fs.ValidPath(strings.TrimSuffix(name, "/")) || strings.TrimSuffix(name, "/") == bootManifestFile {
					http.NotFound(w, r)
					return
				}
				entry := assets[name]
				if entry == nil {
					isAsset := strings.HasPrefix(name, "assets/") || (strings.Contains(name, "/") && hashedAsset.MatchString(name))
					if !isAsset && path.Ext(name) == "" {
						name = "index.html"
						entry = assets[name]
					}
				}
				if entry == nil {
					http.NotFound(w, r)
					return
				}
				if name == "index.html" && resolveBoot != nil && len(variants) > 0 {
					hint := resolveBoot(r)
					cc := "no-cache"
					if hint.private {
						cc = "no-cache, private"
						w.Header().Add("Vary", "Cookie")
					}
					w.Header().Add("Vary", "Accept-Language")
					lang := hint.lang
					if lang != "en-US" {
						lang = "zh-CN"
					}
					v := variants[lang][hint.surface]
					if v == nil {
						v = variants[lang][bootSurfacePending]
					}
					if v != nil {
						if len(v.gz) > 0 && acceptsGzip(r.Header.Get("Accept-Encoding")) {
							writeIndexedBytes(w, r, v.etagGZ, "text/html; charset=utf-8", cc, true, "gzip", v.gz)
							return
						}
						writeIndexedBytes(w, r, v.etag, "text/html; charset=utf-8", cc, len(v.gz) > 0, "", v.plain)
						return
					}
				}
				wantGZ := len(entry.gz) > 0 && acceptsGzip(r.Header.Get("Accept-Encoding"))
				if wantGZ {
					etag := entry.etag
					if etag == "" {
						etag = entry.etagGZ
					}
					writeIndexedBytes(w, r, etag, entry.contentType, entry.cacheControl, entry.varyEncoding, "gzip", entry.gz)
					return
				}
				if len(entry.plain) > 0 {
					writeIndexedBytes(w, r, entry.etag, entry.contentType, entry.cacheControl, entry.varyEncoding, "", entry.plain)
					return
				}
				// Gzip-only asset requested without gzip support: decompress once lazily.
				zr, err := gzip.NewReader(bytes.NewReader(entry.gz))
				if err != nil {
					http.Error(w, "could not decode compressed asset", http.StatusInternalServerError)
					return
				}
				plain, readErr := io.ReadAll(io.LimitReader(zr, 32<<20))
				_ = zr.Close()
				if readErr != nil {
					http.Error(w, "could not read compressed asset", http.StatusInternalServerError)
					return
				}
				writeIndexedBytes(w, r, entry.etagGZ, entry.contentType, entry.cacheControl, entry.varyEncoding, "", plain)
			})
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				setSecurityHeaders(w)
				mux.ServeHTTP(w, r)
			})
		}
	}
	cache := newPanelAssetCache()
	mux := http.NewServeMux()
	mux.Handle("/api", api)
	mux.Handle("/api/", api)
	mux.Handle("/metrics", api)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			name = "index.html"
		}
		if !fs.ValidPath(strings.TrimSuffix(name, "/")) || strings.TrimSuffix(name, "/") == bootManifestFile {
			http.NotFound(w, r)
			return
		}
		asset := strings.HasPrefix(name, "assets/") || strings.Contains(name, "/") && hashedAsset.MatchString(name)
		ext := path.Ext(name)
		compressibleAsset := asset && (ext == ".js" || ext == ".css" || ext == ".svg")
		file, err := files.Open(name)
		if errors.Is(err, fs.ErrNotExist) && compressibleAsset {
			if compressed, gzErr := files.Open(name + ".gz"); gzErr == nil {
				defer func() { _ = compressed.Close() }()
				info, statErr := compressed.Stat()
				if statErr != nil || !info.Mode().IsRegular() {
					http.NotFound(w, r)
					return
				}
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				w.Header().Add("Vary", "Accept-Encoding")
				if contentType := mime.TypeByExtension(ext); contentType != "" {
					w.Header().Set("Content-Type", contentType)
				}
				if acceptsGzip(r.Header.Get("Accept-Encoding")) {
					etag := `"` + strconv.FormatInt(info.Size(), 36) + "-" + strconv.FormatInt(info.ModTime().UnixNano(), 36) + `"`
					w.Header().Set("ETag", etag)
					if r.Header.Get("If-None-Match") == etag {
						w.WriteHeader(http.StatusNotModified)
						return
					}
					w.Header().Set("Content-Encoding", "gzip")
					http.ServeContent(w, r, name, info.ModTime(), compressed)
					return
				}
				if plain, hit := cache.getGunzip(name, info); hit {
					http.ServeContent(w, r, name, info.ModTime(), bytes.NewReader(plain))
					return
				}
				if r.Method == http.MethodHead {
					w.WriteHeader(http.StatusOK)
					return
				}
				zr, zrErr := gzip.NewReader(compressed)
				if zrErr != nil {
					http.Error(w, "could not decode compressed asset", http.StatusInternalServerError)
					return
				}
				prefix, readErr := io.ReadAll(io.LimitReader(zr, maxPanelGunzipCacheBytes+1))
				if readErr != nil {
					_ = zr.Close()
					http.Error(w, "could not read compressed asset", http.StatusInternalServerError)
					return
				}
				if len(prefix) <= maxPanelGunzipCacheBytes {
					_ = zr.Close()
					cache.putGunzip(name, info, prefix)
					http.ServeContent(w, r, name, info.ModTime(), bytes.NewReader(prefix))
					return
				}
				defer func() { _ = zr.Close() }()
				w.WriteHeader(http.StatusOK)
				if _, err := w.Write(prefix); err == nil {
					_, _ = io.Copy(w, io.LimitReader(zr, (32<<20)-int64(len(prefix))))
				}
				return
			}
		}
		if errors.Is(err, fs.ErrNotExist) && !asset && ext == "" {
			name = "index.html"
			file, err = files.Open(name)
			ext = ".html"
		}
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer func() { _ = file.Close() }()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}
		modified := info.ModTime()
		var bodyReader io.ReadSeeker = file
		if asset {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			if data, etag, hasStamp, stamp, immutable, ok := loadMutableOrEmbeddedFile(name, file, info, cache); ok {
				if name == "index.html" && resolveBoot != nil {
					serveBootIndex(
						w,
						r,
						files,
						cache,
						resolveBoot,
						data,
						etag,
						hasStamp,
						stamp,
						immutable,
						info.Size(),
					)
					return
				}
				w.Header().Set("Cache-Control", "no-cache")
				w.Header().Set("ETag", etag)
				if ext == ".webmanifest" {
					w.Header().Set("Content-Type", "application/manifest+json")
				}
				http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
				return
			}
			digest := sha256.New()
			if _, err = io.Copy(digest, file); err == nil {
				_, err = file.Seek(0, io.SeekStart)
			}
			if err != nil {
				http.Error(w, "could not read panel file", http.StatusInternalServerError)
				return
			}
			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("ETag", `"`+hex.EncodeToString(digest.Sum(nil))+`"`)
			modified = time.Time{}
		}
		if ext == ".webmanifest" {
			w.Header().Set("Content-Type", "application/manifest+json")
		}
		if compressibleAsset {
			w.Header().Add("Vary", "Accept-Encoding")
			if acceptsGzip(r.Header.Get("Accept-Encoding")) {
				if compressed, err := files.Open(name + ".gz"); err == nil {
					defer func() { _ = compressed.Close() }()
					if stat, err := compressed.Stat(); err != nil || !stat.Mode().IsRegular() {
						http.NotFound(w, r)
						return
					}
					w.Header().Set("Content-Encoding", "gzip")
					if contentType := mime.TypeByExtension(ext); contentType != "" {
						w.Header().Set("Content-Type", contentType)
					}
					http.ServeContent(w, r, name, info.ModTime(), compressed)
					return
				}
			}
		}
		http.ServeContent(w, r, name, modified, bodyReader)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		setSecurityHeaders(w)
		mux.ServeHTTP(w, r)
	})
}

func acceptsGzip(header string) bool {
	wildcard := false
	for item := range strings.SplitSeq(header, ",") {
		name, params, err := mime.ParseMediaType(strings.TrimSpace(item))
		if err != nil || (name != "gzip" && name != "*") {
			continue
		}
		allowed := true
		if value, ok := params["q"]; ok {
			weight, err := strconv.ParseFloat(value, 64)
			allowed = err == nil && weight > 0 && weight <= 1
		}
		if name == "gzip" {
			return allowed
		}
		wildcard = allowed
	}
	return wildcard
}

var apiGzipPool = sync.Pool{
	New: func() any {
		zw, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return zw
	},
}

type apiGzipWriter struct {
	http.ResponseWriter
	req          *http.Request
	buf          bytes.Buffer
	status       int
	wroteHeader  bool
	passthrough  bool
	headerDecide bool
}

func (g *apiGzipWriter) shouldCompress() bool {
	if g.status != http.StatusOK {
		return false
	}
	h := g.Header()
	if h.Get("Content-Encoding") != "" {
		return false
	}
	ct := h.Get("Content-Type")
	return strings.HasPrefix(ct, "application/json")
}

func (g *apiGzipWriter) WriteHeader(code int) {
	if g.wroteHeader {
		return
	}
	g.status = code
	g.wroteHeader = true
	if !g.shouldCompress() {
		g.passthrough = true
		g.ResponseWriter.WriteHeader(code)
	}
}

func (g *apiGzipWriter) Write(p []byte) (int, error) {
	if !g.wroteHeader {
		g.WriteHeader(http.StatusOK)
	}
	if g.passthrough {
		return g.ResponseWriter.Write(p)
	}
	if !g.headerDecide {
		if !g.shouldCompress() {
			g.passthrough = true
			g.ResponseWriter.WriteHeader(g.status)
			return g.ResponseWriter.Write(p)
		}
		g.headerDecide = true
	}
	return g.buf.Write(p)
}

func (g *apiGzipWriter) finish() {
	if !g.wroteHeader {
		return
	}
	if g.passthrough {
		return
	}
	raw := g.buf.Bytes()
	h := g.Header()
	if len(raw) >= 1024 && acceptsGzip(g.req.Header.Get("Accept-Encoding")) {
		var compressed bytes.Buffer
		zw := apiGzipPool.Get().(*gzip.Writer)
		zw.Reset(&compressed)
		_, wErr := zw.Write(raw)
		cErr := zw.Close()
		zw.Reset(io.Discard)
		apiGzipPool.Put(zw)
		if wErr == nil && cErr == nil && compressed.Len() < len(raw) {
			h.Del("Content-Length")
			h.Set("Content-Encoding", "gzip")
			h.Add("Vary", "Accept-Encoding")
			g.ResponseWriter.WriteHeader(g.status)
			_, _ = g.ResponseWriter.Write(compressed.Bytes())
			return
		}
	}
	g.ResponseWriter.WriteHeader(g.status)
	if len(raw) > 0 {
		_, _ = g.ResponseWriter.Write(raw)
	}
}

func (g *apiGzipWriter) Unwrap() http.ResponseWriter {
	return g.ResponseWriter
}

func apiGzipMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead ||
			!acceptsGzip(r.Header.Get("Accept-Encoding")) ||
			strings.EqualFold(r.Header.Get("Upgrade"), "websocket") ||
			strings.HasSuffix(r.URL.Path, "/delays") ||
			strings.Contains(r.URL.Path, "/stream/") {
			next.ServeHTTP(w, r)
			return
		}
		gw := &apiGzipWriter{ResponseWriter: w, req: r, status: http.StatusOK}
		defer gw.finish()
		next.ServeHTTP(gw, r)
	})
}

func setSecurityHeaders(w http.ResponseWriter) {
	w.Header().Set("Content-Security-Policy", panelCSPDefault)
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("X-Content-Type-Options", "nosniff")
}
