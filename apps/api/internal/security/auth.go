package security

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/bcrypt"
)

const (
	sessionCookieName = "hoprism_session"
	maxPasswordBytes  = 1024
)

type Role string

const (
	RoleAdmin Role = "admin"
	RoleUser  Role = "user"
)

type BackendScope string

const (
	ScopeAll      BackendScope = "all"
	ScopeSelected BackendScope = "selected"
)

type BackendPerm string

const (
	PermReadonly BackendPerm = "readonly"
	PermOperate  BackendPerm = "operate"
)

// UserSnapshot is an immutable view of a user's authentication and backend permissions.
type UserSnapshot struct {
	ID                string
	Username          string
	DisplayName       string
	PasswordHash      string
	Role              Role
	BackendScope      BackendScope
	DefaultPermission BackendPerm
	BackendPerms      map[string]BackendPerm
	Disabled          bool
	TokenVersion      uint64
}

func (u *UserSnapshot) IsAdmin() bool {
	return u != nil && u.Role == RoleAdmin
}

func (u *UserSnapshot) BackendPermission(backendID string) (BackendPerm, bool) {
	if u == nil || u.Disabled || backendID == "" {
		return "", false
	}
	if u.Role == RoleAdmin {
		return PermOperate, true
	}
	if u.BackendScope == ScopeAll {
		if u.DefaultPermission == PermReadonly {
			return PermReadonly, true
		}
		return PermOperate, true
	}
	perm, ok := u.BackendPerms[backendID]
	return perm, ok
}

func (u *UserSnapshot) CanReadBackend(backendID string) bool {
	_, ok := u.BackendPermission(backendID)
	return ok
}

func (u *UserSnapshot) CanOperateBackend(backendID string) bool {
	perm, ok := u.BackendPermission(backendID)
	return ok && perm == PermOperate
}

type Principal struct {
	User *UserSnapshot
}

func (p *Principal) IsAdmin() bool {
	return p != nil && p.User.IsAdmin()
}

func (p *Principal) CanReadBackend(backendID string) bool {
	return p != nil && p.User.CanReadBackend(backendID)
}

func (p *Principal) CanOperateBackend(backendID string) bool {
	return p != nil && p.User.CanOperateBackend(backendID)
}

type DirectorySnapshot struct {
	UsersByID     map[string]*UserSnapshot
	UsersByName   map[string]*UserSnapshot
	SetupRequired bool
}

type AuthOptions struct {
	TrustedProxyCIDRs string
	SessionSecret     []byte
	SessionEpoch      uint64
	PublicOrigin      *url.URL
	PublicOrigins     []*url.URL
}

type revocationChannel struct {
	ctx    context.Context
	cancel context.CancelFunc
	refs   int
}

type Authenticator struct {
	trustedProxies []netip.Prefix
	publicOrigin   *url.URL
	publicOrigins  []*url.URL
	dummyHash      string

	secretMu     sync.RWMutex
	signingKey   []byte
	sessionEpoch uint64
	globalCtx    context.Context
	globalRevoke context.CancelFunc

	snapshot atomic.Pointer[DirectorySnapshot]

	revMu        sync.Mutex
	userStreams  map[string]*revocationChannel
	grantStreams map[string]*revocationChannel

	rateMu         sync.Mutex
	failures       map[string][]time.Time
	attempts       []time.Time
	checking       int
	checkingByIP   map[string]int
	lastPrune      time.Time
	lastLimitAudit time.Time
}

func deriveSigningKey(secret []byte) []byte {
	h := sha256.New()
	h.Write([]byte("hoprism-session-v2:"))
	h.Write(secret)
	return h.Sum(nil)
}

func parseTrustedProxies(rawList string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, raw := range strings.Split(rawList, ",") {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		prefix, err := netip.ParsePrefix(raw)
		if err != nil {
			if addr, addrErr := netip.ParseAddr(raw); addrErr == nil {
				clean := addr.Unmap().WithZone("")
				prefix = netip.PrefixFrom(clean, clean.BitLen())
			} else {
				return nil, fmt.Errorf("invalid HOPRISM_AUTH_TRUSTED_PROXY_CIDRS entry %q: %w", raw, err)
			}
		} else if addr := prefix.Addr(); addr.Is4In6() && prefix.Bits() >= 96 {
			prefix = netip.PrefixFrom(addr.Unmap().WithZone(""), prefix.Bits()-96)
		} else if addr.Zone() != "" {
			prefix = netip.PrefixFrom(addr.WithZone(""), prefix.Bits())
		}
		out = append(out, prefix)
	}
	return out, nil
}

func NewAuthenticator(opts AuthOptions) (*Authenticator, error) {
	proxies, err := parseTrustedProxies(opts.TrustedProxyCIDRs)
	if err != nil {
		return nil, err
	}
	if len(opts.SessionSecret) < 16 {
		return nil, errors.New("session secret too short")
	}
	dummy := dummyPasswordHash
	initialEpoch := opts.SessionEpoch
	if initialEpoch == 0 {
		initialEpoch = 1
	}
	ctx, cancel := context.WithCancel(context.Background())
	publicOrigins := opts.PublicOrigins
	if len(publicOrigins) == 0 && opts.PublicOrigin != nil {
		publicOrigins = []*url.URL{opts.PublicOrigin}
	}
	auth := &Authenticator{
		trustedProxies: proxies,
		publicOrigin:   opts.PublicOrigin,
		publicOrigins:  publicOrigins,
		dummyHash:      dummy,
		signingKey:     deriveSigningKey(opts.SessionSecret),
		sessionEpoch:   initialEpoch,
		globalCtx:      ctx,
		globalRevoke:   cancel,
		userStreams:    make(map[string]*revocationChannel),
		grantStreams:   make(map[string]*revocationChannel),
		failures:       make(map[string][]time.Time),
		checkingByIP:   make(map[string]int),
	}
	auth.ReplaceSnapshot(nil)
	return auth, nil
}

func (a *Authenticator) Snapshot() *DirectorySnapshot {
	if a == nil {
		return &DirectorySnapshot{SetupRequired: true}
	}
	snap := a.snapshot.Load()
	if snap == nil {
		return &DirectorySnapshot{SetupRequired: true}
	}
	return snap
}

func (a *Authenticator) ReplaceSnapshot(users []*UserSnapshot) {
	byID := make(map[string]*UserSnapshot, len(users))
	byName := make(map[string]*UserSnapshot, len(users))
	for _, u := range users {
		if u == nil {
			continue
		}
		cloned := *u
		if len(u.BackendPerms) > 0 {
			cloned.BackendPerms = make(map[string]BackendPerm, len(u.BackendPerms))
			for k, v := range u.BackendPerms {
				cloned.BackendPerms[k] = v
			}
		} else {
			cloned.BackendPerms = map[string]BackendPerm{}
		}
		byID[cloned.ID] = &cloned
		byName[cloned.Username] = &cloned
	}
	a.snapshot.Store(&DirectorySnapshot{
		UsersByID:     byID,
		UsersByName:   byName,
		SetupRequired: len(byID) == 0,
	})
}

func grantKey(userID, backendID string) string {
	return userID + "\x00" + backendID
}

func acquireRevocationChannel(m map[string]*revocationChannel, key string) (*revocationChannel, func()) {
	ch, ok := m[key]
	if !ok {
		ctx, cancel := context.WithCancel(context.Background())
		ch = &revocationChannel{ctx: ctx, cancel: cancel}
		m[key] = ch
	}
	ch.refs++
	return ch, func() {
		ch.refs--
		if ch.refs <= 0 && m[key] == ch {
			ch.cancel()
			delete(m, key)
		}
	}
}

// RevokeUser cancels all active real-time streams for a specific user without disturbing others.
func (a *Authenticator) RevokeUser(userID string) {
	if a == nil || userID == "" {
		return
	}
	a.revMu.Lock()
	defer a.revMu.Unlock()
	if ch, ok := a.userStreams[userID]; ok {
		ch.cancel()
		delete(a.userStreams, userID)
	}
	prefix := userID + "\x00"
	for key, ch := range a.grantStreams {
		if strings.HasPrefix(key, prefix) {
			ch.cancel()
			delete(a.grantStreams, key)
		}
	}
}

// RevokeUserBackend cancels active real-time streams for a user on a specific backend.
func (a *Authenticator) RevokeUserBackend(userID, backendID string) {
	if a == nil || userID == "" || backendID == "" {
		return
	}
	a.revMu.Lock()
	defer a.revMu.Unlock()
	key := grantKey(userID, backendID)
	if ch, ok := a.grantStreams[key]; ok {
		ch.cancel()
		delete(a.grantStreams, key)
	}
}

// RevokeBackend cancels active real-time streams for all users on a deleted backend.
func (a *Authenticator) RevokeBackend(backendID string) {
	if a == nil || backendID == "" {
		return
	}
	a.revMu.Lock()
	defer a.revMu.Unlock()
	suffix := "\x00" + backendID
	for key, ch := range a.grantStreams {
		if strings.HasSuffix(key, suffix) {
			ch.cancel()
			delete(a.grantStreams, key)
		}
	}
}

// AdvanceEpoch publishes the new global epoch only after the corresponding DB write succeeds.
func (a *Authenticator) AdvanceEpoch(floor uint64, persist func(uint64) error) error {
	a.secretMu.Lock()
	defer a.secretMu.Unlock()
	next := max(floor, a.sessionEpoch) + 1
	if next == 0 {
		return errors.New("session epoch overflow")
	}
	if err := persist(next); err != nil {
		return err
	}
	if a.globalRevoke != nil {
		a.globalRevoke()
		a.globalCtx, a.globalRevoke = context.WithCancel(context.Background())
	}
	a.sessionEpoch = next
	return nil
}

// StreamContext subscribes to global, user, and backend-grant revocation before
// verifying the cookie and backend read permission so concurrent revocations cannot race.
func (a *Authenticator) StreamContext(r *http.Request, backendID string) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(r.Context())
	principal, ok := a.Authenticate(r)
	if !ok || !principal.CanReadBackend(backendID) {
		cancel()
		return ctx, cancel
	}
	uid := principal.User.ID

	a.secretMu.RLock()
	globalSession := a.globalCtx
	a.secretMu.RUnlock()

	a.revMu.Lock()
	userCh, releaseUser := acquireRevocationChannel(a.userStreams, uid)
	grantCh, releaseGrant := acquireRevocationChannel(a.grantStreams, grantKey(uid, backendID))
	a.revMu.Unlock()

	stopGlobal := context.AfterFunc(globalSession, cancel)
	stopUser := context.AfterFunc(userCh.ctx, cancel)
	stopGrant := context.AfterFunc(grantCh.ctx, cancel)

	// Recheck after subscribing so a concurrent revocation between initial check and AfterFunc cannot leak.
	rechecked, ok := a.Authenticate(r)
	if !ok || rechecked.User.ID != uid || !rechecked.CanReadBackend(backendID) || globalSession.Err() != nil || userCh.ctx.Err() != nil || grantCh.ctx.Err() != nil {
		cancel()
	}

	return ctx, func() {
		stopGlobal()
		stopUser()
		stopGrant()
		cancel()
		a.revMu.Lock()
		releaseUser()
		releaseGrant()
		a.revMu.Unlock()
	}
}

func (a *Authenticator) SessionEpoch() uint64 {
	if a == nil {
		return 0
	}
	a.secretMu.RLock()
	epoch := a.sessionEpoch
	a.secretMu.RUnlock()
	return epoch
}

const (
	bcryptCost        = 12
	dummyPasswordHash = "$2a$12$AEtdmWMQpM9SWP34n53QP.S7LpdmgDmYOJZ2nUrMHqXs5n5O/uh5O" // #nosec G101 -- fixed dummy hash for constant-time missing-user checks.
)

func passwordDigest(password string) []byte {
	sum := sha256.Sum256([]byte(password))
	dst := make([]byte, base64.RawStdEncoding.EncodedLen(len(sum)))
	base64.RawStdEncoding.Encode(dst, sum[:])
	return dst
}

func HashPassword(password string) (string, error) {
	if len(password) > maxPasswordBytes {
		return "", fmt.Errorf("password exceeds %d bytes", maxPasswordBytes)
	}
	if password == "" {
		return "", errors.New("password cannot be empty")
	}
	hash, err := bcrypt.GenerateFromPassword(passwordDigest(password), bcryptCost)
	if err != nil {
		return "", err
	}
	return string(hash), nil
}

const (
	minValidBcryptCost = 10
	maxValidBcryptCost = 14
)

func ValidPasswordHash(encoded string) bool {
	cost, err := bcrypt.Cost([]byte(encoded))
	return err == nil && cost >= minValidBcryptCost && cost <= maxValidBcryptCost
}

func VerifyPassword(password, encoded string) bool {
	if password == "" || len(password) > maxPasswordBytes {
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(encoded), passwordDigest(password)) == nil
}

// VerifyCredentials checks username + password against the current snapshot in constant-ish time,
// performing a dummy bcrypt check when the user is absent or disabled to prevent enumeration.
func (a *Authenticator) VerifyCredentials(username, password string) (*UserSnapshot, bool) {
	if a == nil || len(password) > maxPasswordBytes || password == "" {
		return nil, false
	}
	snap := a.Snapshot()
	u := snap.UsersByName[username]
	if u == nil || u.Disabled {
		_ = VerifyPassword(password, a.dummyHash)
		return nil, false
	}
	if !VerifyPassword(password, u.PasswordHash) {
		return nil, false
	}
	return u, true
}

func remoteAddrIP(remoteAddr string) (netip.Addr, bool) {
	host := remoteAddr
	if h, _, err := net.SplitHostPort(remoteAddr); err == nil {
		host = h
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(host))
	if err != nil {
		return netip.Addr{}, false
	}
	return addr.Unmap().WithZone(""), true
}

func (a *Authenticator) containsTrustedProxy(addr netip.Addr) bool {
	for _, prefix := range a.trustedProxies {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

func (a *Authenticator) isTrustedProxy(r *http.Request) bool {
	addr, ok := remoteAddrIP(r.RemoteAddr)
	if !ok {
		return false
	}
	return a.containsTrustedProxy(addr)
}

func (a *Authenticator) ClientIP(r *http.Request) string {
	if a != nil && len(a.trustedProxies) > 0 && a.isTrustedProxy(r) {
		if xff := strings.Join(r.Header.Values("X-Forwarded-For"), ","); xff != "" {
			parts := strings.Split(xff, ",")
			var lastValid string
			for i := len(parts) - 1; i >= 0; i-- {
				addr, err := netip.ParseAddr(strings.TrimSpace(parts[i]))
				if err != nil {
					break
				}
				unmapped := addr.Unmap().WithZone("")
				lastValid = unmapped.String()
				if !a.containsTrustedProxy(unmapped) {
					return lastValid
				}
			}
			if lastValid != "" {
				return lastValid
			}
		}
	}
	if addr, ok := remoteAddrIP(r.RemoteAddr); ok {
		return addr.String()
	}
	return r.RemoteAddr
}

func (a *Authenticator) Authenticate(r *http.Request) (*Principal, bool) {
	if a == nil || r == nil {
		return nil, false
	}
	cookie, err := r.Cookie(a.cookieName(r))
	if err != nil {
		return nil, false
	}
	uid, userVer, ok := a.verifyToken(cookie.Value, time.Now())
	if !ok {
		return nil, false
	}
	u := a.Snapshot().UsersByID[uid]
	if u == nil || u.Disabled || u.TokenVersion != userVer {
		return nil, false
	}
	return &Principal{User: u}, true
}

func (a *Authenticator) signToken(uid string, tokenVersion uint64, expiresAt time.Time) string {
	a.secretMu.RLock()
	key := a.signingKey
	epoch := a.sessionEpoch
	a.secretMu.RUnlock()

	payload := uid + "|" + strconv.FormatUint(tokenVersion, 10) + "|" + strconv.FormatUint(epoch, 10) + "|" + strconv.FormatInt(expiresAt.Unix(), 10)
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(payload))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." + sig
}

func (a *Authenticator) verifyToken(token string, now time.Time) (string, uint64, bool) {
	encodedPayload, encodedSig, ok := strings.Cut(token, ".")
	if !ok || encodedPayload == "" || encodedSig == "" {
		return "", 0, false
	}
	rawPayload, err := base64.RawURLEncoding.DecodeString(encodedPayload)
	if err != nil {
		return "", 0, false
	}
	gotSig, err := base64.RawURLEncoding.DecodeString(encodedSig)
	if err != nil {
		return "", 0, false
	}
	a.secretMu.RLock()
	key := a.signingKey
	minEpoch := a.sessionEpoch
	a.secretMu.RUnlock()

	mac := hmac.New(sha256.New, key)
	mac.Write(rawPayload)
	if !hmac.Equal(gotSig, mac.Sum(nil)) {
		return "", 0, false
	}
	parts := strings.Split(string(rawPayload), "|")
	if len(parts) != 4 || parts[0] == "" {
		return "", 0, false
	}
	userVer, err := strconv.ParseUint(parts[1], 10, 64)
	if err != nil || userVer == 0 {
		return "", 0, false
	}
	epoch, err := strconv.ParseUint(parts[2], 10, 64)
	if err != nil || epoch != minEpoch {
		return "", 0, false
	}
	exp, err := strconv.ParseInt(parts[3], 10, 64)
	if err != nil || now.Unix() >= exp {
		return "", 0, false
	}
	return parts[0], userVer, true
}

// IsSecureRequest reports whether the request arrived over HTTPS directly, via a configured
// HTTPS public origin, or via X-Forwarded-Proto from a trusted proxy.
func (a *Authenticator) IsSecureRequest(r *http.Request) bool {
	if a == nil {
		return r.TLS != nil
	}
	return a.isSecureRequest(r)
}

func isLocalOrPrivatePeer(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(host))
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	return addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() || cgnatPrefix.Contains(addr)
}

func (a *Authenticator) isSecureRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	matchesHTTPSOrigin := false
	for _, origin := range a.publicOrigins {
		if origin != nil && origin.Scheme == "https" && equalAuthority(origin, &url.URL{Scheme: "https", Host: r.Host}) {
			matchesHTTPSOrigin = true
			break
		}
	}
	hasForwardedProto := false
	forwardedHTTPS := false
	if raw := r.Header.Values("X-Forwarded-Proto"); len(raw) > 0 {
		hasForwardedProto = true
		chain := strings.Split(strings.Join(raw, ","), ",")
		forwardedHTTPS = strings.EqualFold(strings.TrimSpace(chain[len(chain)-1]), "https")
	}
	if len(a.trustedProxies) > 0 {
		if !a.isTrustedProxy(r) {
			return false
		}
		if hasForwardedProto {
			return forwardedHTTPS
		}
		return matchesHTTPSOrigin
	}
	return matchesHTTPSOrigin && isLocalOrPrivatePeer(r.RemoteAddr)
}

func (a *Authenticator) cookieName(r *http.Request) string {
	if a.isSecureRequest(r) {
		return "__Host-" + sessionCookieName
	}
	return sessionCookieName
}

func (a *Authenticator) IssueSessionCookie(w http.ResponseWriter, r *http.Request, user *UserSnapshot) {
	const ttl = 7 * 24 * time.Hour
	http.SetCookie(w, &http.Cookie{
		Name:     a.cookieName(r),
		Value:    a.signToken(user.ID, user.TokenVersion, time.Now().Add(ttl)),
		Path:     "/",
		MaxAge:   int(ttl.Seconds()),
		HttpOnly: true,
		Secure:   a.isSecureRequest(r),
		SameSite: http.SameSiteStrictMode,
	})
}

func (a *Authenticator) ClearSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     a.cookieName(r),
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   a.isSecureRequest(r),
		SameSite: http.SameSiteStrictMode,
	})
}

const (
	rateLimitWindow        = 15 * time.Minute
	rateLimitMax           = 10
	acctRateLimitMax       = rateLimitMax * 2
	globalLimit            = 120
	globalSuspectLimit     = 80
	globalWindow           = time.Minute
	maxPasswordChecks      = 8
	maxPerIPPasswordChecks = 2
	maxRateLimitKeys       = 4096
	rateLimitPruneInterval = time.Minute
)

func rateLimitKey(ip, username string) string {
	addr, err := netip.ParseAddr(strings.TrimSpace(ip))
	host := ip
	if err == nil {
		addr = addr.Unmap().WithZone("")
		if addr.Is6() {
			host = netip.PrefixFrom(addr, 64).Masked().String()
		} else {
			host = addr.String()
		}
	}
	if username == "" {
		return host
	}
	return host + "|" + username
}

// Record at most one throttling event per global window, even across different clients.
func (a *Authenticator) ShouldAuditLoginLimit(now time.Time) bool {
	a.rateMu.Lock()
	defer a.rateMu.Unlock()
	if now.Sub(a.lastLimitAudit) < globalWindow {
		return false
	}
	a.lastLimitAudit = now
	return true
}

// BeginLogin atomically reserves the hash slot and sliding-window budgets for (IP), (IP, username), and account.
func (a *Authenticator) BeginLogin(ip, username string, now time.Time) (finish func(bool), retry time.Duration) {
	release, done, retry := a.BeginLoginCheck(ip, username, now)
	if done == nil {
		return nil, retry
	}
	return func(success bool) {
		release()
		done(success)
	}, 0
}

// BeginLoginCheck separates bcrypt concurrency slot release from failure-window recording so callers
// can release the CPU slot before database commits.
func (a *Authenticator) BeginLoginCheck(ip, username string, now time.Time) (releaseSlot func(), finish func(bool), retry time.Duration) {
	a.rateMu.Lock()
	defer a.rateMu.Unlock()
	ipKey := rateLimitKey(ip, "")
	if a.checking >= maxPasswordChecks || a.checkingByIP[ipKey] >= maxPerIPPasswordChecks {
		return nil, nil, time.Second
	}
	a.attempts = slices.DeleteFunc(a.attempts, func(t time.Time) bool { return now.Sub(t) >= globalWindow })
	pruneKey := func(k string) []time.Time {
		valid := slices.DeleteFunc(a.failures[k], func(t time.Time) bool { return now.Sub(t) >= rateLimitWindow })
		if len(valid) == 0 {
			delete(a.failures, k)
			return nil
		}
		a.failures[k] = valid
		return valid
	}
	if len(a.failures) > maxRateLimitKeys || now.Sub(a.lastPrune) >= rateLimitPruneInterval {
		for host := range a.failures {
			pruneKey(host)
		}
		a.lastPrune = now
	}
	if len(a.failures) > maxRateLimitKeys {
		type candidate struct {
			key    string
			locked bool
			oldest time.Time
		}
		entries := make([]candidate, 0, len(a.failures))
		for k, times := range a.failures {
			threshold := rateLimitMax
			if strings.HasPrefix(k, "acct|") {
				threshold = acctRateLimitMax
			} else if !strings.Contains(k, "|") {
				threshold = rateLimitMax * 2
			}
			var oldest time.Time
			if len(times) > 0 {
				oldest = times[0]
			}
			entries = append(entries, candidate{key: k, locked: len(times) >= threshold, oldest: oldest})
		}
		slices.SortFunc(entries, func(left, right candidate) int {
			if left.locked != right.locked {
				if !left.locked {
					return -1
				}
				return 1
			}
			return left.oldest.Compare(right.oldest)
		})
		excess := len(entries) - maxRateLimitKeys
		for _, entry := range entries[:excess] {
			delete(a.failures, entry.key)
		}
	}
	userKey := rateLimitKey(ip, username)
	acctKey := ""
	if username != "" {
		acctKey = "acct|" + username
	}
	ipTimes := pruneKey(ipKey)
	if len(ipTimes) >= rateLimitMax*2 {
		return nil, nil, rateLimitWindow - now.Sub(ipTimes[0])
	}
	var userTimes []time.Time
	if userKey != ipKey {
		userTimes = pruneKey(userKey)
		if len(userTimes) >= rateLimitMax {
			return nil, nil, rateLimitWindow - now.Sub(userTimes[0])
		}
	}
	var acctTimes []time.Time
	if acctKey != "" {
		acctTimes = pruneKey(acctKey)
		if len(acctTimes) >= acctRateLimitMax {
			return nil, nil, rateLimitWindow - now.Sub(acctTimes[0])
		}
	}
	limit := globalLimit
	if len(ipTimes) > 0 || len(userTimes) > 0 {
		limit = globalSuspectLimit
	}
	if len(a.attempts) >= limit {
		return nil, nil, globalWindow - now.Sub(a.attempts[0])
	}
	a.checking++
	a.checkingByIP[ipKey]++
	a.attempts = append(a.attempts, now)
	a.failures[ipKey] = append(ipTimes, now)
	if userKey != ipKey {
		a.failures[userKey] = append(userTimes, now)
	}
	if acctKey != "" {
		a.failures[acctKey] = append(acctTimes, now)
	}
	var releaseOnce sync.Once
	release := func() {
		releaseOnce.Do(func() {
			a.rateMu.Lock()
			defer a.rateMu.Unlock()
			a.checking--
			if remaining := a.checkingByIP[ipKey] - 1; remaining <= 0 {
				delete(a.checkingByIP, ipKey)
			} else {
				a.checkingByIP[ipKey] = remaining
			}
		})
	}
	var finishOnce sync.Once
	done := func(success bool) {
		finishOnce.Do(func() {
			release()
			if !success {
				return
			}
			a.rateMu.Lock()
			defer a.rateMu.Unlock()
			// Remove only this successful attempt from the IP-wide bucket so a valid
			// low-privilege login cannot reset failure counts against other usernames.
			ipTimes := a.failures[ipKey]
			for i := len(ipTimes) - 1; i >= 0; i-- {
				if ipTimes[i].Equal(now) {
					ipTimes = slices.Delete(ipTimes, i, i+1)
					break
				}
			}
			if len(ipTimes) == 0 {
				delete(a.failures, ipKey)
			} else {
				a.failures[ipKey] = ipTimes
			}
			if userKey != ipKey {
				a.failures[userKey] = slices.DeleteFunc(a.failures[userKey], func(t time.Time) bool { return !t.After(now) })
				if len(a.failures[userKey]) == 0 {
					delete(a.failures, userKey)
				}
			}
			if acctKey != "" {
				a.failures[acctKey] = slices.DeleteFunc(a.failures[acctKey], func(t time.Time) bool { return !t.After(now) })
				if len(a.failures[acctKey]) == 0 {
					delete(a.failures, acctKey)
				}
			}
		})
	}
	return release, done, 0
}
