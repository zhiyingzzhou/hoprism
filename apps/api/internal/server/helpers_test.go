package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"testing"

	"hoprism/internal/config"
	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/dae"
	"hoprism/internal/platform/problem"
	"hoprism/internal/security"
	"hoprism/internal/store"
	"hoprism/internal/subscription"
)

type (
	app                     = Server
	endpoint                = coreclient.Endpoint
	Backend                 = contract.Backend
	BackendHealth           = contract.BackendHealth
	BackendInput            = contract.BackendInput
	BackupInfo              = contract.BackupInfo
	CoreRequest             = contract.CoreRequest
	ControllerFailureReason = contract.ControllerFailureReason
	DNSOverride             = contract.DNSOverride
	Enhancements            = contract.Enhancements
	GroupIconEdit           = contract.GroupIconEdit
	Hop                     = contract.Hop
	MetricsHistoryPoint     = contract.MetricsHistoryPoint
	Preferences             = contract.Preferences
	Profile                 = contract.Profile
	ProfileInput            = contract.ProfileInput
	ProfileOptions          = contract.ProfileOptions
	ProfileDocument         = contract.ProfileDocument
	ProfileSettings         = contract.ProfileSettings
	ProfileSettingsChange   = contract.ProfileSettingsChange
	ProxyModePatchResult    = contract.ProxyModePatchResult
	ProxyPACChange          = contract.ProxyPACChange
	ProxyPACDocument        = contract.ProxyPACDocument
	ProxyPACDraft           = contract.ProxyPACDraft
	Problem                 = contract.Problem
	Revision                = contract.Revision
	Rule                    = contract.Rule
	RuleHints               = contract.RuleHints
	RuleSource              = contract.RuleSource
	ScriptEntry             = contract.ScriptEntry
	Sequence                = contract.Sequence
	SourceFailureReason     = contract.SourceFailureReason
	SourceRuleChange        = contract.SourceRuleChange
	State                   = contract.State
	TunFields               = contract.TunFields
	TunSettings             = contract.TunSettings
	TunStatus               = contract.TunStatus
	TunStatusAvailability   = contract.TunStatusAvailability
	WebdavSettings          = contract.WebdavSettings
	WebhookSettings         = contract.WebhookSettings
	WebhookSettingsInput    = contract.WebhookSettingsInput
	Workspace               = contract.Workspace
	Archive                 = contract.Archive
	AuditLogEntry           = contract.AuditLogEntry
	AuthSession             = contract.AuthSession
	DescribeBackendParams   = contract.DescribeBackendParams
	ExportMihomoParams      = contract.ExportMihomoParams
	ReadProxyPACParams      = contract.ReadProxyPACParams
	SaveBaselineParams      = contract.SaveBaselineParams
	ReadTunSettingsParams   = contract.ReadTunSettingsParams
	EditTunSettingsParams   = contract.EditTunSettingsParams
	RestoreRevisionParams   = contract.RestoreRevisionParams
	PreviewActivationParams = contract.PreviewActivationParams
	PreviewRevisionParams   = contract.PreviewRevisionParams
	ReadRuleSourceParams    = contract.ReadRuleSourceParams
	ChangeSourceRuleParams  = contract.ChangeSourceRuleParams
	ActivateParams          = contract.ActivateParams
	PublicationPreview      = contract.PublicationPreview
	Activation              = contract.Activation
	sourceNetwork           = subscription.Network
	subscriptionFetch       = subscription.FetchOptions
	sourceError             = subscription.SourceError
	storedProxyPAC          = struct {
		Revision string                 `json:"revision"`
		Draft    contract.ProxyPACDraft `json:"draft"`
		Token    string                 `json:"token"`
		Text     string                 `json:"text"`
	}
)

const (
	testAdminID                          = "usr-test-admin"
	testAdminUsername                    = "admin"
	testAdminPassword                    = "TestAdminPassword123!"
	CoreAuth                             = contract.CoreAuth
	CoreHTTP                             = contract.CoreHTTP
	CoreNotFound                         = contract.CoreNotFound
	CoreBadResponse                      = contract.CoreBadResponse
	CoreUnreachable                      = contract.CoreUnreachable
	CoreSourceChanged                    = contract.CoreSourceChanged
	ProbeFailed                          = contract.ProbeFailed
	ProbeTimeout                         = contract.ProbeTimeout
	SourceConnect                        = contract.SourceConnect
	SourceContent                        = contract.SourceContent
	SourceDNS                            = contract.SourceDNS
	SourceFakeIP                         = contract.SourceFakeIP
	SourceHTTP                           = contract.SourceHTTP
	SourceProxy                          = contract.SourceProxy
	SourceRedirect                       = contract.SourceRedirect
	SourceTLS                            = contract.SourceTLS
	SourceTimeout                        = contract.SourceTimeout
	SourceTooLarge                       = contract.SourceTooLarge
	SourceURL                            = contract.SourceURL
	TunBlocked                           = contract.TunBlocked
	TunReady                             = contract.TunReady
	TunUnknown                           = contract.TunUnknown
	TunUnsupported                       = contract.TunUnsupported
	WebhookSettingsInputTemplateBark     = contract.WebhookSettingsInputTemplateBark
	WebhookSettingsInputTemplateDiscord  = contract.WebhookSettingsInputTemplateDiscord
	WebhookSettingsInputTemplateFeishu   = contract.WebhookSettingsInputTemplateFeishu
	WebhookSettingsInputTemplateGeneric  = contract.WebhookSettingsInputTemplateGeneric
	WebhookSettingsInputTemplateTelegram = contract.WebhookSettingsInputTemplateTelegram
)

func openApp() (*Server, error) { return Open() }
func (s *Server) close() error  { return s.Close() }
func newPanelRequest(method, target string, body io.Reader) *http.Request {
	req := httptest.NewRequest(method, target, body)
	req.Header.Set("X-Hoprism-Request", "1")
	return req
}

func (s *Server) routes() http.Handler {
	base := s.Routes()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(r.Cookies()) == 0 && !s.auth.Snapshot().SetupRequired {
			if admin := primaryTestAdmin(s.auth.Snapshot()); admin != nil {
				rec := httptest.NewRecorder()
				s.auth.IssueSessionCookie(rec, r, admin)
				clone := r.Clone(r.Context())
				for _, c := range rec.Result().Cookies() {
					clone.AddCookie(c)
				}
				r = clone
			}
		}
		base.ServeHTTP(w, r)
	})
}

func primaryTestAdmin(snap *security.DirectorySnapshot) *security.UserSnapshot {
	if snap == nil {
		return nil
	}
	if u := snap.UsersByID[testAdminID]; u != nil && u.IsAdmin() && !u.Disabled {
		return u
	}
	ids := make([]string, 0, len(snap.UsersByID))
	for id, u := range snap.UsersByID {
		if u != nil && u.IsAdmin() && !u.Disabled {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	if len(ids) > 0 {
		return snap.UsersByID[ids[0]]
	}
	return nil
}

var (
	testAdminHashOnce sync.Once
	testAdminHashVal  string
)

func cachedTestAdminHash(t testing.TB) string {
	t.Helper()
	testAdminHashOnce.Do(func() {
		h, err := security.HashPassword(testAdminPassword)
		if err != nil {
			t.Fatal(err)
		}
		testAdminHashVal = h
	})
	return testAdminHashVal
}

func seedTestAdmin(t testing.TB, srv *Server) string {
	t.Helper()
	var existingID string
	if err := srv.db.QueryRow(`SELECT id FROM users WHERE role = 'admin' AND disabled = 0 ORDER BY created_at ASC LIMIT 1`).Scan(&existingID); err == nil {
		_ = srv.reloadAuthSnapshot()
		return existingID
	}
	hash := cachedTestAdminHash(t)
	now := stamp()
	if _, err := srv.db.Exec(
		`INSERT INTO users(id, username, display_name, password_hash, role, backend_scope, default_permission, disabled, token_version, created_at, updated_at) VALUES(?, ?, ?, ?, 'admin', 'all', 'operate', 0, 1, ?, ?)`,
		testAdminID, testAdminUsername, "Administrator", hash, now, now,
	); err != nil {
		t.Fatal(err)
	}
	if err := srv.reloadAuthSnapshot(); err != nil {
		t.Fatal(err)
	}
	return testAdminID
}

func readUserPreferences(t testing.TB, srv *Server, userID string) Preferences {
	t.Helper()
	var raw []byte
	if err := srv.reader().QueryRow(`SELECT value FROM user_preferences WHERE user_id = ?`, userID).Scan(&raw); err != nil {
		t.Fatalf("readUserPreferences(%s): %v", userID, err)
	}
	var out Preferences
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("unmarshal user_preferences(%s): %v", userID, err)
	}
	return out
}

func loginTestUser(t testing.TB, router http.Handler, username, password string) []*http.Cookie {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"username": username, "password": password})
	req := newPanelRequest(http.MethodPost, "http://localhost/api/auth/login", strings.NewReader(string(body)))
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("login(%s) status = %d: %s", username, rec.Code, rec.Body.String())
	}
	return rec.Result().Cookies()
}
func send(w http.ResponseWriter, status int, data any) { problem.WriteJSON(w, status, data) }
func failErr(w http.ResponseWriter, r *http.Request, status int, detail string, err error) {
	problem.WriteError(w, r, status, detail, err)
}
func upstreamStatus(status int) int { return problem.UpstreamStatus(status) }
func responseIssue(method, path string, status int, raw []byte) error {
	return problem.ResponseIssue(method, path, status, raw)
}
func readSubscription(ctx context.Context, rawURL string, trusted []string, settings subscriptionFetch) (string, error) {
	return subscription.ReadSubscription(ctx, rawURL, trusted, settings)
}
func fetchSource(ctx context.Context, rawURL string, trusted ...string) (string, error) {
	return subscription.FetchSource(ctx, rawURL, trusted...)
}

var publicAddress = subscription.PublicAddress

func panelHandler(api http.Handler, files http.FileSystem) http.Handler {
	return PanelHandler(api, files)
}

func seedPrimaryBackend(t *testing.T, srv *Server, address, secret string) {
	t.Helper()
	input := contract.BackendInput{
		Name:   "Mihomo",
		Kind:   "mihomo",
		Url:    normalizedURL(address),
		Secret: &secret,
	}
	if secret != "" && srv.cipher != nil {
		sealed, err := srv.cipher.EncryptString(secret)
		if err != nil {
			t.Fatal(err)
		}
		input.Secret = &sealed
	}
	sourceVer := key()
	metricsEpoch := key()
	raw, err := json.Marshal(storedBackend{
		BackendInput:  input,
		SourceVersion: sourceVer,
		MetricsEpoch:  metricsEpoch,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.persistBackend(context.Background(), "primary", raw, false, false, metricsEpoch, sourceVer); err != nil {
		t.Fatal(err)
	}
}

func seedTrustedHosts(t *testing.T, srv *Server, hosts ...string) {
	t.Helper()
	clean, err := subscription.NormalizeHosts(hosts)
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(clean)
	if _, err := srv.db.Exec(`INSERT OR REPLACE INTO kv VALUES('trusted-hosts',?)`, encoded); err != nil {
		t.Fatal(err)
	}
}

func normalize(ctx context.Context, input ProfileInput, trusted ...string) (object, error) {
	return normalizeWith(ctx, input, trusted, subscriptionFetch{}, Enhancements{})
}

func normalizeWith(ctx context.Context, input ProfileInput, trusted []string, fetch subscriptionFetch, global Enhancements, output ...*[]ScriptEntry) (object, error) {
	source, err := parseProfileSource(input)
	if err != nil {
		return nil, err
	}
	var trace *[]ScriptEntry
	if len(output) > 0 {
		trace = output[0]
	}
	return normalizeProfile(ctx, make(chan struct{}, 2), input, source, trusted, fetch, global, trace, nil)
}

func daeOperation(ctx context.Context, ep endpoint, input CoreRequest) ([]byte, int, error) {
	return dae.Operation(ctx, ep, input)
}
func daeSettle(ctx context.Context, ep endpoint, id, op string) ([]byte, int, error) {
	return dae.Settle(ctx, ep, id, op)
}
func sqliteURI(path, query string) string { return store.SQLiteURI(path, query) }

var _ = config.Load
