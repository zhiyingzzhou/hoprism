package server

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/pac"
	"hoprism/internal/platform/problem"
)

type cachedBackendRecord struct {
	raw        string
	ep         coreclient.Endpoint
	decodeErr  error
	corruptErr bool
}

type cachedPubDigest struct {
	rawHash            [32]byte
	hasBaseline        bool
	baselineDigest     string
	baselineDecodeErr  error
	hasArtifactContent bool
	artifactProof      string
	artifactDraft      string
	artifactDecodeErr  error
	artifactRaw        confirmedPublication // only proof/draft/meta; Content cleared!
}

type cachedProfileList struct {
	items     []contract.Profile
	jsonBytes []byte
	drafts    map[string]string
	errCount  int
	usages    []int64 // expire timestamps > 0
}

type cachedUserPrefs struct {
	raw  []byte
	lang string
}

type cachedPAC struct {
	stored pac.Stored
	etag   string
	body   []byte
}

type workspaceSnapshot struct {
	seq                 uint64
	generation          string
	generationErr       error
	trustedHosts        []string
	trustedHostsErr     error
	autoBackupGlobalRaw []byte
	backendsOrder       []string
	backends            map[string]*cachedBackendRecord
	protected           map[string]bool
	profilesByBackend   map[string]*cachedProfileList
	pacByBackend        map[string]*cachedPAC
	stateByBackend      map[string]contract.State
	uncertainByBackend  map[string]string
	baseProofByBackend  map[string]string
	baseProofInvalid    map[string]bool
	enhByBackend        map[string]contract.Enhancements
	pubDigestByBackend  map[string]*cachedPubDigest
	baseDigestByBackend map[string]*cachedPubDigest
	userPrefs           map[string]cachedUserPrefs
	defaultAdminLang    string
}

type workspaceCache struct {
	mu          sync.Mutex
	ptr         atomic.Pointer[workspaceSnapshot]
	backendMemo map[string]*cachedBackendRecord // key: backendID -> cached decoded record (if raw matches)
	baseMemo    map[string]*cachedPubDigest     // key: backendID -> cached baseline digest
	pubMemo     map[string]*cachedPubDigest     // key: backendID -> cached publication digest
}

func newWorkspaceCache() *workspaceCache {
	return &workspaceCache{
		backendMemo: make(map[string]*cachedBackendRecord, 8),
		baseMemo:    make(map[string]*cachedPubDigest, 8),
		pubMemo:     make(map[string]*cachedPubDigest, 8),
	}
}

func (s *Server) currentWorkspace() (*workspaceSnapshot, error) {
	if s == nil || s.wsCache == nil || s.dbWriteSeq == nil {
		return nil, errors.New("workspace cache unavailable")
	}
	seq := s.dbWriteSeq.Load()
	if snap := s.wsCache.ptr.Load(); snap != nil && snap.seq == seq {
		return snap, nil
	}
	s.wsCache.mu.Lock()
	defer s.wsCache.mu.Unlock()
	seq = s.dbWriteSeq.Load()
	if snap := s.wsCache.ptr.Load(); snap != nil && snap.seq == seq {
		return snap, nil
	}
	snap, err := s.loadWorkspaceSnapshotLocked(seq)
	if err != nil {
		return nil, err
	}
	// Only publish if no concurrent write committed while we were reading.
	if s.dbWriteSeq.Load() == seq {
		s.wsCache.ptr.Store(snap)
	}
	return snap, nil
}

func (s *Server) loadWorkspaceSnapshotLocked(seq uint64) (*workspaceSnapshot, error) {
	db := s.reader()
	if db == nil {
		return nil, errors.New("database handle unavailable")
	}
	snap := &workspaceSnapshot{
		seq:                 seq,
		backends:            make(map[string]*cachedBackendRecord, 4),
		protected:           make(map[string]bool, 4),
		profilesByBackend:   make(map[string]*cachedProfileList, 4),
		pacByBackend:        make(map[string]*cachedPAC, 4),
		stateByBackend:      make(map[string]contract.State, 4),
		uncertainByBackend:  make(map[string]string, 4),
		baseProofByBackend:  make(map[string]string, 4),
		baseProofInvalid:    make(map[string]bool, 4),
		enhByBackend:        make(map[string]contract.Enhancements, 4),
		pubDigestByBackend:  make(map[string]*cachedPubDigest, 4),
		baseDigestByBackend: make(map[string]*cachedPubDigest, 4),
		userPrefs:           make(map[string]cachedUserPrefs, 4),
	}

	// 1. Load backends and protected status in one query.
	bRows, err := db.Query(`SELECT id, input, (` + libraryProtectedSQL("backends.id") + `) FROM backends ORDER BY (id='primary') DESC, rowid`) //nolint:gosec // libraryProtectedSQL returns a compile-time constant SQL fragment
	if err != nil {
		return nil, err
	}
	defer func() { _ = bRows.Close() }()
	nextBackendMemo := make(map[string]*cachedBackendRecord, len(s.wsCache.backendMemo))
	for bRows.Next() {
		var id, raw string
		var prot bool
		if scanErr := bRows.Scan(&id, &raw, &prot); scanErr != nil {
			return nil, scanErr
		}
		snap.backendsOrder = append(snap.backendsOrder, id)
		snap.protected[id] = prot
		if prev, ok := s.wsCache.backendMemo[id]; ok && prev.raw == raw {
			snap.backends[id] = prev
			nextBackendMemo[id] = prev
			continue
		}
		rec := &cachedBackendRecord{raw: raw}
		var input storedBackend
		if json.Unmarshal([]byte(raw), &input) != nil {
			rec.corruptErr = true
		} else {
			ep, decErr := s.decodeConnection(id, input)
			if decErr != nil {
				rec.decodeErr = decErr
			} else {
				rec.ep = ep
			}
		}
		snap.backends[id] = rec
		nextBackendMemo[id] = rec
	}
	if err := bRows.Err(); err != nil {
		return nil, err
	}
	s.wsCache.backendMemo = nextBackendMemo

	// 2. Load hot kv keys (excluding large untouched baseline/publication blobs when digest matches).
	profileOrders := make(map[string]map[string]int, 4)
	genFound := false
	nextBaseMemo := make(map[string]*cachedPubDigest, len(s.wsCache.baseMemo))
	nextPubMemo := make(map[string]*cachedPubDigest, len(s.wsCache.pubMemo))
	kvRows, err := db.Query(`SELECT k, value FROM kv`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = kvRows.Close() }()
	for kvRows.Next() {
		var k string
		var raw []byte
		if scanErr := kvRows.Scan(&k, &raw); scanErr != nil {
			return nil, scanErr
		}
		switch k {
		case "panel-generation":
			genFound = true
			snap.generationErr = json.Unmarshal(raw, &snap.generation)
			continue
		case "trusted-hosts":
			snap.trustedHostsErr = json.Unmarshal(raw, &snap.trustedHosts)
			continue
		case "auto-backup-settings":
			snap.autoBackupGlobalRaw = append([]byte(nil), raw...)
			continue
		}
		prefix, id, ok := strings.Cut(k, ":")
		if !ok {
			continue
		}
		switch prefix {
		case "profile-order":
			var order []string
			if json.Unmarshal(raw, &order) == nil {
				ranks := make(map[string]int, len(order))
				for i, pid := range order {
					if _, exists := ranks[pid]; !exists {
						ranks[pid] = i
					}
				}
				profileOrders[id] = ranks
			}
		case "proxy-pac":
			var entry pac.Stored
			if json.Unmarshal(raw, &entry) == nil {
				body := []byte(entry.Text)
				snap.pacByBackend[id] = &cachedPAC{
					stored: entry,
					etag:   sha256ETag(body),
					body:   body,
				}
			}
		case "state":
			st := contract.State{Hops: []contract.Hop{}}
			if json.Unmarshal(raw, &st) == nil {
				snap.stateByBackend[id] = st
			}
		case "uncertain":
			var u string
			if json.Unmarshal(raw, &u) == nil {
				snap.uncertainByBackend[id] = u
			}
		case "baseline-proof":
			var p string
			if json.Unmarshal(raw, &p) != nil {
				snap.baseProofInvalid[id] = true
			} else {
				snap.baseProofByBackend[id] = p
			}
		case "profile-enhancements":
			var enh contract.Enhancements
			if json.Unmarshal(raw, &enh) == nil {
				snap.enhByBackend[id] = enh
			}
		case "baseline":
			sum := sha256.Sum256(raw)
			if prev, hit := s.wsCache.baseMemo[id]; hit && prev.rawHash == sum {
				snap.baseDigestByBackend[id] = prev
				nextBaseMemo[id] = prev
				continue
			}
			entry := &cachedPubDigest{rawHash: sum}
			var sealed string
			if err := json.Unmarshal(raw, &sealed); err != nil {
				entry.baselineDecodeErr = err
			} else if sealed != "" {
				plain, decErr := s.openConfigText(sealed)
				if decErr != nil {
					entry.baselineDecodeErr = decErr
				} else {
					entry.hasBaseline = plain != ""
					entry.baselineDigest = contentDigest(plain)
				}
			}
			snap.baseDigestByBackend[id] = entry
			nextBaseMemo[id] = entry
		case "publication":
			sum := sha256.Sum256(raw)
			if prev, hit := s.wsCache.pubMemo[id]; hit && prev.rawHash == sum {
				snap.pubDigestByBackend[id] = prev
				nextPubMemo[id] = prev
				continue
			}
			entry := &cachedPubDigest{rawHash: sum}
			var pub confirmedPublication
			if err := json.Unmarshal(raw, &pub); err != nil {
				entry.artifactDecodeErr = err
			} else if pub.Content != "" {
				plain, decErr := s.openConfigText(pub.Content)
				if decErr != nil {
					entry.artifactDecodeErr = decErr
				} else {
					entry.hasArtifactContent = plain != ""
				}
				pub.Content = ""
				entry.artifactProof = pub.Proof
				entry.artifactDraft = pub.Draft
				entry.artifactRaw = pub
			} else {
				entry.artifactProof = pub.Proof
				entry.artifactDraft = pub.Draft
				entry.artifactRaw = pub
			}
			snap.pubDigestByBackend[id] = entry
			nextPubMemo[id] = entry
		}
	}
	if err := kvRows.Err(); err != nil {
		_ = kvRows.Close()
		return nil, err
	}
	_ = kvRows.Close()
	if !genFound {
		snap.generationErr = sql.ErrNoRows
	}
	s.wsCache.baseMemo = nextBaseMemo
	s.wsCache.pubMemo = nextPubMemo

	// 3. Load profile summaries ordered per backend.
	pRows, err := db.Query(`SELECT backend, id, summary, CASE WHEN json_extract(summary,'$.remote') AND json_extract(summary,'$.host') IS NULL THEN coalesce(json_extract(input,'$.url'),'') ELSE '' END FROM profiles`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = pRows.Close() }()
	type rawProfEntry struct {
		item      contract.Profile
		draftHash string
	}
	rawProfiles := make(map[string][]rawProfEntry, len(snap.backendsOrder))
	for pRows.Next() {
		var bID, pID, source string
		var raw []byte
		if scanErr := pRows.Scan(&bID, &pID, &raw, &source); scanErr != nil {
			return nil, scanErr
		}
		var meta struct {
			contract.Profile
			DraftHash string `json:"draftHash"`
		}
		if json.Unmarshal(raw, &meta) != nil {
			continue
		}
		if meta.NextUpdate == nil {
			updated, _ := time.Parse(time.RFC3339Nano, meta.Updated)
			meta.NextUpdate = profileNextAfter(meta.Profile, updated)
		}
		if source != "" {
			if address, parseErr := url.Parse(source); parseErr == nil && address.Host != "" {
				host := address.Host
				meta.Host = &host
			}
		}
		rawProfiles[bID] = append(rawProfiles[bID], rawProfEntry{item: meta.Profile, draftHash: meta.DraftHash})
	}
	if err := pRows.Err(); err != nil {
		return nil, err
	}

	for bID, list := range rawProfiles {
		ranks := profileOrders[bID]
		sort.Slice(list, func(i, j int) bool {
			ri, oki := ranks[list[i].item.Id]
			rj, okj := ranks[list[j].item.Id]
			if oki != okj {
				return oki
			}
			if oki && ri != rj {
				return ri < rj
			}
			if list[i].item.Updated != list[j].item.Updated {
				return list[i].item.Updated > list[j].item.Updated
			}
			return list[i].item.Id < list[j].item.Id
		})
		entry := &cachedProfileList{
			items:  make([]contract.Profile, len(list)),
			drafts: make(map[string]string, len(list)),
		}
		for i, rpe := range list {
			entry.items[i] = rpe.item
			entry.drafts[rpe.item.Id] = rpe.draftHash
			if rpe.item.Status == "refresh-error" {
				entry.errCount++
			}
			if rpe.item.Usage != nil {
				if exp, ok := (*rpe.item.Usage)["expire"]; ok && exp > 0 {
					entry.usages = append(entry.usages, exp)
				}
			}
		}
		entry.jsonBytes, _ = json.Marshal(entry.items)
		snap.profilesByBackend[bID] = entry
	}

	// 4. Load user preferences for zero-SQLite boot hints and /api/bootstrap.
	uRows, err := db.Query(`SELECT user_id, value FROM user_preferences`)
	if err == nil {
		defer func() { _ = uRows.Close() }()
		for uRows.Next() {
			var uid string
			var val []byte
			if uRows.Scan(&uid, &val) != nil {
				continue
			}
			var langHolder struct {
				Language string `json:"language"`
			}
			_ = json.Unmarshal(val, &langHolder)
			lang := ""
			if langHolder.Language == "en-US" || langHolder.Language == "zh-CN" {
				lang = langHolder.Language
			}
			snap.userPrefs[uid] = cachedUserPrefs{
				raw:  append([]byte(nil), val...),
				lang: lang,
			}
		}
		if rErr := uRows.Err(); rErr != nil {
			return nil, rErr
		}
	}
	var adminLang sql.NullString
	if err := db.QueryRow(`SELECT json_extract(up.value, '$.language') FROM user_preferences up JOIN users u ON u.id = up.user_id WHERE u.role='admin' AND u.disabled=0 ORDER BY u.created_at ASC LIMIT 1`).Scan(&adminLang); err == nil {
		if adminLang.String == "en-US" || adminLang.String == "zh-CN" {
			snap.defaultAdminLang = adminLang.String
		}
	}

	return snap, nil
}

func (snap *workspaceSnapshot) expectedEndpoint(id string, version *string) (coreclient.Endpoint, error) {
	rec, ok := snap.backends[id]
	if !ok {
		if version != nil {
			return coreclient.Endpoint{}, problem.ErrSourceChanged
		}
		return coreclient.Endpoint{}, sql.ErrNoRows
	}
	if rec.corruptErr {
		return coreclient.Endpoint{}, errors.New("corrupt backend record")
	}
	if rec.decodeErr != nil {
		return coreclient.Endpoint{}, rec.decodeErr
	}
	if version != nil && rec.ep.SourceVersion != *version {
		return coreclient.Endpoint{}, problem.ErrSourceChanged
	}
	return rec.ep, nil
}

// Bootstrap implements GET /api/bootstrap, returning session, preferences, and visible backends in one RTT.
func (s *Server) Bootstrap(w http.ResponseWriter, r *http.Request) {
	authSnap := s.auth.Snapshot()
	if authSnap.SetupRequired {
		problem.WriteJSON(w, http.StatusOK, contract.BootstrapResponse{
			Session: contract.AuthSession{
				SetupRequired: true,
				Authenticated: false,
			},
		})
		return
	}
	principal := requestPrincipal(r.Context())
	ok := principal != nil && principal.User != nil
	if !ok {
		principal, ok = s.auth.Authenticate(r)
	}
	if !ok || principal == nil || principal.User == nil {
		problem.WriteJSON(w, http.StatusOK, contract.BootstrapResponse{
			Session: contract.AuthSession{
				SetupRequired: false,
				Authenticated: false,
			},
		})
		return
	}
	user := toSessionUser(principal.User)
	resp := contract.BootstrapResponse{
		Session: contract.AuthSession{
			SetupRequired: false,
			Authenticated: true,
			User:          &user,
		},
	}
	if ws, err := s.currentWorkspace(); err == nil && ws.generationErr == nil {
		w.Header().Set("X-Hoprism-Generation", ws.generation)
		prefs := contract.Preferences{}
		if up, found := ws.userPrefs[principal.User.ID]; found && len(up.raw) > 0 {
			_ = json.Unmarshal(up.raw, &prefs)
		}
		if principal.IsAdmin() && len(ws.autoBackupGlobalRaw) > 0 {
			var globalMap map[string]any
			if json.Unmarshal(ws.autoBackupGlobalRaw, &globalMap) == nil {
				for _, k := range autoBackupSettingKeys {
					if v, exists := globalMap[k]; exists {
						prefs[k] = v
					}
				}
			}
		}
		resp.Preferences = &prefs

		backends := make([]contract.Backend, 0, len(ws.backendsOrder))
		for _, id := range ws.backendsOrder {
			if !principal.CanReadBackend(id) {
				continue
			}
			rec := ws.backends[id]
			if rec == nil || rec.corruptErr || rec.decodeErr != nil {
				continue
			}
			b := rec.ep.Backend
			b.Removable = !ws.protected[id] && principal.IsAdmin()
			backends = append(backends, b)
		}
		resp.Backends = &backends
	}
	problem.WriteJSON(w, http.StatusOK, resp)
}
