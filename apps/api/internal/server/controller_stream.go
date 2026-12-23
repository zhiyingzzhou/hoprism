package server

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/coder/websocket"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/dae"

	"hoprism/internal/platform/problem"
	"hoprism/internal/security"
	"hoprism/internal/stream"
)

const sourceChangedClose = stream.SourceChangedClose

func newHub() *stream.Hub {
	streamHTTP := coreclient.ControllerClient(0)
	if tr, ok := streamHTTP.Transport.(*http.Transport); ok {
		tr.ResponseHeaderTimeout = 15 * time.Second
		tr.IdleConnTimeout = 60 * time.Second
	}
	return stream.NewHub(coreclient.HTTPClient(), stream.DaeClient{
		Credential: func(ctx context.Context, ep stream.Endpoint) (string, error) {
			return dae.Auth.Credential(ctx, coreclient.Endpoint{
				Backend:  contract.Backend{Id: ep.ID, Kind: ep.Kind, SourceVersion: ep.SourceVersion},
				URL:      ep.URL,
				Secret:   ep.Secret,
				Username: ep.Username,
			})
		},
		Drop:       dae.Auth.Drop,
		StreamHTTP: streamHTTP,
	})
}

func streamEndpoint(ep coreclient.Endpoint) stream.Endpoint {
	return stream.Endpoint{
		ID:            ep.Id,
		Kind:          ep.Kind,
		URL:           ep.URL,
		Secret:        ep.Secret,
		Username:      ep.Username,
		SourceVersion: ep.SourceVersion,
		MetricsEpoch:  ep.MetricsEpoch,
	}
}

// Resolve a binding under short read locks. The websocket never holds either lock.
func (s *Server) streamEndpoint(id string, expected *string) (coreclient.Endpoint, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	s.bindings.RLock()
	defer s.bindings.RUnlock()
	return s.expectedEndpoint(id, expected)
}

func (s *Server) subscribeCurrent(ctx context.Context, ep coreclient.Endpoint, topic string, summary, delta bool, revision uint64) (chan []byte, *stream.Feed, func()) {
	for ctx.Err() == nil && !s.streams.IsClosed() {
		var (
			frames   chan []byte
			upstream *stream.Feed
			leave    func()
		)
		if summary && topic == "connections" {
			frames, upstream, leave = s.streams.SubscribeSummary(streamEndpoint(ep), topic, revision)
		} else if delta && topic == "connections" {
			frames, upstream, leave = s.streams.SubscribeDelta(streamEndpoint(ep), topic, revision)
		} else {
			frames, upstream, leave = s.streams.Subscribe(streamEndpoint(ep), topic, revision)
		}
		if frames != nil {
			return frames, upstream, leave
		}
		if s.streams.IsClosed() {
			break
		}
		revision = s.streams.Revision.Load()
		current, err := s.streamEndpoint(ep.Id, &ep.SourceVersion)
		if err != nil || current.SourceVersion != ep.SourceVersion {
			break
		}
	}
	return nil, nil, nil
}

func (s *Server) subscribeLogsCurrent(ctx context.Context, ep coreclient.Endpoint, revision uint64, since uint64, limit int, ringID string) ([]stream.LogRecord, chan stream.LogRecord, *stream.Feed, func()) {
	for ctx.Err() == nil && !s.streams.IsClosed() {
		if history, frames, upstream, leave := s.streams.SubscribeLogs(streamEndpoint(ep), revision, since, limit, ringID); frames != nil {
			return history, frames, upstream, leave
		}
		if s.streams.IsClosed() {
			break
		}
		revision = s.streams.Revision.Load()
		current, err := s.streamEndpoint(ep.Id, &ep.SourceVersion)
		if err != nil || current.SourceVersion != ep.SourceVersion {
			break
		}
	}
	return nil, nil, nil, nil
}

func (s *Server) streamSourceChanged(backend string, expected *string) bool {
	if expected == nil {
		return false
	}
	_, err := s.streamEndpoint(backend, expected)
	return errors.Is(err, problem.ErrSourceChanged)
}

func (s *Server) ClearBackendLogs(w http.ResponseWriter, r *http.Request, id string, params contract.ClearBackendLogsParams) {
	ep, ok := s.coreEndpoint(w, r, id, &params.XHoprismSource)
	if !ok {
		return
	}
	s.streams.ClearLogs(ep.Id, ep.SourceVersion)
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) Stream(w http.ResponseWriter, r *http.Request, backend, topic string, params contract.StreamParams) {
	requestCtx := r.Context()
	session, stop := s.auth.StreamContext(r, backend)
	defer stop()
	handshakeCanceled := func() bool {
		if session.Err() == nil {
			return false
		}
		if requestCtx.Err() != nil {
			return true
		}
		// RevokeBackend also cancels session when a backend is deleted or recreated;
		// only return 401 when the user's authentication or permission is actually gone.
		if principal, ok := s.auth.Authenticate(r); !ok || !principal.CanReadBackend(backend) {
			problem.WriteCoded(w, r, http.StatusUnauthorized, "UNAUTHORIZED", "请重新登录", "Please sign in again.")
			return true
		}
		return false
	}
	if handshakeCanceled() {
		return
	}
	r = r.WithContext(session)
	switch topic {
	case "traffic", "connections", "logs", "memory", "events":
	default:
		problem.WriteCoded(w, r, http.StatusNotFound, "UNKNOWN_STREAM", "未知数据流", "Unknown stream topic.")
		return
	}
	revision := s.streams.Revision.Load()
	ep, err := s.streamEndpoint(backend, params.SourceVersion)
	stale := errors.Is(err, problem.ErrSourceChanged)
	status := 0
	var failureErr error
	if err != nil || (ep.Kind != "dae" && topic == "events") || (ep.Kind == "dae" && topic != "logs" && topic != "events") {
		status = http.StatusNotFound
		failureErr = problem.NewLocalizedError("STREAM_UNSUPPORTED", "", "此后端不提供该 WebSocket", "This backend does not provide this WebSocket stream.")
	} else if ep.Kind == "dae" {
		caps, upstream, capErr := dae.Capabilities(r.Context(), ep)
		if capErr != nil {
			status = problem.UpstreamStatus(upstream)
			failureErr = capErr
		} else if !caps.Allows(topic, "") {
			status = http.StatusConflict
			failureErr = problem.NewLocalizedError("STREAM_UNAVAILABLE", "", "后端未声明此实时资源", "Backend does not advertise this realtime resource.")
		}
	}
	replayMode := topic == "logs" && params.Replay != nil && *params.Replay
	var since uint64
	if params.Since != nil && *params.Since > 0 {
		since = uint64(*params.Since)
	}
	limit := stream.MaxLogReplayLimit
	if params.Limit != nil && *params.Limit > 0 {
		limit = min(*params.Limit, stream.MaxLogReplayLimit)
	}

	var frames chan []byte
	var logHistory []stream.LogRecord
	var logFrames chan stream.LogRecord
	if status == 0 && topic == "logs" && ep.Kind != "dae" && strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		var upstream *stream.Feed
		var unsubscribe func()
		if replayMode {
			logHistory, logFrames, upstream, unsubscribe = s.subscribeLogsCurrent(r.Context(), ep, revision, since, limit, ptr(params.RingId))
		} else {
			frames, upstream, unsubscribe = s.subscribeCurrent(r.Context(), ep, topic, false, false, revision)
		}
		if upstream != nil {
			defer unsubscribe()
			select {
			case <-upstream.Ready:
			case <-upstream.Ctx.Done():
			case <-session.Done():
			}
		}
		if upstream == nil || upstream.Ctx.Err() != nil {
			status = http.StatusServiceUnavailable
			failureErr = problem.NewLocalizedError("LOG_STREAM_UNAVAILABLE", "", "日志流暂不可用", "Log stream is temporarily unavailable.")
		}
	}
	// The panel boundary compares origins with default ports normalized. The
	// WebSocket library compares literal authorities, so align the accepted pair.
	if origin := r.Header.Get("Origin"); origin != "" && s.acceptsPanelRequest(r) {
		if parsed, err := security.PanelOrigin(origin); err == nil && parsed != nil && parsed.Host != r.Host {
			r = r.Clone(r.Context())
			r.Host = parsed.Host
		}
	}
	if handshakeCanceled() {
		return
	}
	stale = stale || s.streamSourceChanged(backend, params.SourceVersion)
	backendCanceled := session.Err() != nil
	// Revocation propagates asynchronously. If the binding changed during the
	// handshake, send 1013 before a late cancellation can force-close the socket.
	if !backendCanceled && status == 0 && params.SourceVersion == nil && revision != s.streams.Revision.Load() {
		backendCanceled = s.streamSourceChanged(backend, &ep.SourceVersion)
	}
	if status != 0 && !stale && !backendCanceled {
		problem.WriteErr(w, r, status, failureErr)
		return
	}
	// Use requestCtx for the WebSocket upgrade so a backend-deletion cancellation
	// can still complete the upgrade and send 4009 or 1013 cleanly.
	if backendCanceled {
		r = r.WithContext(requestCtx)
	}
	ws, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer func() { _ = ws.CloseNow() }()
	if stale {
		_ = ws.Close(sourceChangedClose, "Controller source changed")
		return
	}
	if backendCanceled {
		_ = ws.Close(websocket.StatusTryAgainLater, "Upstream unavailable")
		return
	}
	disconnect := context.AfterFunc(session, func() { _ = ws.CloseNow() })
	defer disconnect()
	closeUnavailable := func() {
		if s.streamSourceChanged(backend, params.SourceVersion) {
			_ = ws.Close(sourceChangedClose, "Controller source changed")
		} else {
			_ = ws.Close(websocket.StatusTryAgainLater, "Upstream unavailable")
		}
	}
	ctx := ws.CloseRead(r.Context())
	if replayMode {
		if logFrames == nil {
			var unsubscribe func()
			logHistory, logFrames, _, unsubscribe = s.subscribeLogsCurrent(ctx, ep, revision, since, limit, ptr(params.RingId))
			if logFrames == nil {
				closeUnavailable()
				return
			}
			defer unsubscribe()
		}
		for start := 0; start < len(logHistory); start += stream.ReplayChunkSize {
			end := min(start+stream.ReplayChunkSize, len(logHistory))
			payload := stream.MarshalReplayBatch(logHistory[start:end])
			deadline, cancel := context.WithTimeout(ctx, 5*time.Second)
			err = ws.Write(deadline, websocket.MessageText, payload)
			cancel()
			if err != nil {
				return
			}
		}
		logHistory = nil
		for {
			select {
			case <-ctx.Done():
				return
			case rec, ok := <-logFrames:
				if !ok {
					closeUnavailable()
					return
				}
				deadline, cancel := context.WithTimeout(ctx, 5*time.Second)
				err = ws.Write(deadline, websocket.MessageText, stream.MarshalEnrichedLogFrame(rec))
				cancel()
				if err != nil {
					return
				}
			}
		}
	}
	summaryMode := topic == "connections" && ptr(params.Summary)
	deltaMode := topic == "connections" && !summaryMode && params.Mode != nil && *params.Mode == contract.Delta
	if frames == nil {
		var unsubscribe func()
		frames, _, unsubscribe = s.subscribeCurrent(ctx, ep, topic, summaryMode, deltaMode, revision)
		if frames == nil {
			closeUnavailable()
			return
		}
		defer unsubscribe()
	}
	for {
		select {
		case <-ctx.Done():
			return
		case raw, ok := <-frames:
			if !ok {
				closeUnavailable()
				return
			}
			deadline, cancel := context.WithTimeout(ctx, 5*time.Second)
			err = ws.Write(deadline, websocket.MessageText, raw)
			cancel()
			if err != nil {
				return
			}
		}
	}
}
