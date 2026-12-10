package huggingface

import (
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/upstream"
)

// A client that is logged in to Hugging Face sends its token with every
// request. Depsilo answers it public first: the request is served without
// the token, through the shared cache, and only an answer that a token could
// change (401, 403, 404, 429 or an upstream failure) is retried with the
// token, at an Upstream trusted with client credentials (forward_credentials,
// by default https://huggingface.co alone). A token never reaches any other
// Upstream, logged-in users share the cache of public models, and in mainland
// China public models keep coming through hf-mirror.com.

// tokenRoutingMessage explains an answer to a request with a token that no
// trusted Upstream could answer.
const tokenRoutingMessage = "Depsilo sends Hugging Face tokens only to huggingface.co (or an upstream with forward_credentials), which this instance cannot reach now; public files keep working; for gated or private repositories make huggingface.co reachable ([egress] upstream_proxy)"

// selectorViews is the part of upstream.PassiveRecoverySelector that keeps a
// pass on the members it may use.
type selectorViews interface {
	View(include, prefer func(*upstream.Upstream) bool) *upstream.PassiveRecoverySelector
}

func forwardsCredentials(member *upstream.Upstream) bool { return member.ForwardCredentials }

// requestCarriesCredentials reports a Hugging Face credential in the
// Authorization header (a Depsilo project token is not one) or the query.
func requestCarriesCredentials(request *http.Request) bool {
	return upstreamAuthorization(request) != "" || hasCredentialQuery(request.URL.Query())
}

// withSelector returns a view of h that selects through selector, and that
// bypasses the shared cache unless cache is set.
func (h *Handler) withSelector(selector upstream.Selector, cache bool) *Handler {
	view := *h
	view.selector = selector
	if !cache {
		view.cacheMgr = nil
	}
	return &view
}

// routeCredentialed serves a request that carries a client credential.
func (h *Handler) routeCredentialed(c *gin.Context, parsed Parsed, path string, outcome *serveOutcome) {
	views, ok := h.selector.(selectorViews)
	if !ok {
		// Without views a pass cannot be kept on trusted members; the
		// resolver still sends the credential to trusted members only.
		h.serve(c, parsed, path, outcome)
		return
	}
	repository, hasRepository := repositoryForParsed(parsed)
	visibility := visibilityUnknown
	if hasRepository {
		visibility = h.visibility.get(repository.packageName)
	}
	// A credential in the query cannot be removed from the request, and a
	// repository known to need a token gains nothing from an anonymous try.
	var held *heldResponse
	if !hasCredentialQuery(c.Request.URL.Query()) && visibility != visibilityNeedsToken {
		var committed bool
		held, committed = h.anonymousPass(c, parsed, path, views, visibility, outcome)
		if committed {
			if hasRepository && c.Writer.Status() < http.StatusBadRequest {
				h.visibility.set(repository.packageName, visibilityPublic)
			}
			return
		}
		if hasRepository && answerNeedsToken(held) {
			h.visibility.set(repository.packageName, visibilityNeedsToken)
		}
	}
	h.trustedPass(c, parsed, path, views, held, outcome)
}

// anonymousPass serves the request without its Authorization header through
// the normal pipeline and the shared cache. While a repository's visibility
// is unknown, trusted members are tried first as long as they are healthy, so
// the name of a private repository stays on huggingface.co whenever it is
// reachable. It commits every answer a token cannot change and holds the
// others for the trusted pass.
func (h *Handler) anonymousPass(c *gin.Context, parsed Parsed, path string, views selectorViews, visibility repositoryVisibility, outcome *serveOutcome) (*heldResponse, bool) {
	pass := h
	if visibility != visibilityPublic {
		pass = h.withSelector(views.View(nil, forwardsCredentials), true)
	}
	original := c.Request
	anonymous := original.Clone(original.Context())
	anonymous.Header.Del("Authorization")
	writer := newDeferredWriter(c, anonymousAnswerCommits)
	c.Request, c.Writer = anonymous, writer
	passOutcome := *outcome
	pass.serve(c, parsed, path, &passOutcome)
	committed := writer.finish()
	c.Request, c.Writer = original, writer.underlying
	if committed {
		*outcome = passOutcome
		return nil, true
	}
	return writer.heldAnswer(), false
}

// anonymousAnswerCommits keeps back the answers a token could change, and
// Depsilo's own failures, for the trusted pass.
func anonymousAnswerCommits(status int, localFailure bool) bool {
	if localFailure {
		return false
	}
	switch {
	case status == http.StatusUnauthorized, status == http.StatusForbidden,
		status == http.StatusNotFound, status == http.StatusTooManyRequests:
		return false
	case status >= http.StatusInternalServerError:
		return false
	}
	return true
}

// trustedPass serves the request with its credentials through the members
// trusted with them, without the shared cache: a gated or private answer is
// never stored. Any upstream answer is the client's. When no trusted member
// can answer, the held anonymous answer is replayed, or 503 when there is
// none, with an explanation.
func (h *Handler) trustedPass(c *gin.Context, parsed Parsed, path string, views selectorViews, held *heldResponse, outcome *serveOutcome) {
	pass := h.withSelector(views.View(forwardsCredentials, nil), false)
	writer := newDeferredWriter(c, func(_ int, localFailure bool) bool { return !localFailure })
	c.Writer = writer
	passOutcome := *outcome
	pass.serve(c, parsed, path, &passOutcome)
	committed := writer.finish()
	c.Writer = writer.underlying
	if committed {
		*outcome = passOutcome
		return
	}
	if held != nil {
		held.replay(c, tokenRoutingMessage)
		return
	}
	c.Header("X-Error-Message", tokenRoutingMessage)
	c.String(http.StatusServiceUnavailable, tokenRoutingMessage)
}

// answerNeedsToken reports an anonymous answer that only a token can change:
// the repository is gated, private, or unknown to an anonymous client.
func answerNeedsToken(held *heldResponse) bool {
	if held == nil {
		return false
	}
	switch held.status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return true
	case http.StatusNotFound:
		switch strings.ToLower(strings.TrimSpace(held.header.Get("X-Error-Code"))) {
		case "reponotfound", "gatedrepo":
			return true
		}
	}
	return false
}

type repositoryVisibility uint8

const (
	visibilityUnknown repositoryVisibility = iota
	visibilityPublic
	visibilityNeedsToken
)

const (
	visibilityTTL   = 10 * time.Minute
	visibilityLimit = 4096
)

// visibilityMemo remembers, for a short time, whether a repository answered
// an anonymous request. It is shared by every view of a handler.
type visibilityMemo struct {
	mu      sync.Mutex
	entries map[string]visibilityEntry
	now     func() time.Time
}

type visibilityEntry struct {
	visibility repositoryVisibility
	expiresAt  time.Time
}

func newVisibilityMemo() *visibilityMemo {
	return &visibilityMemo{entries: make(map[string]visibilityEntry), now: time.Now}
}

func (memo *visibilityMemo) get(repository string) repositoryVisibility {
	if memo == nil {
		return visibilityUnknown
	}
	memo.mu.Lock()
	defer memo.mu.Unlock()
	entry, ok := memo.entries[repository]
	if !ok || !memo.now().Before(entry.expiresAt) {
		return visibilityUnknown
	}
	return entry.visibility
}

func (memo *visibilityMemo) set(repository string, visibility repositoryVisibility) {
	if memo == nil {
		return
	}
	memo.mu.Lock()
	defer memo.mu.Unlock()
	now := memo.now()
	if _, known := memo.entries[repository]; !known && len(memo.entries) >= visibilityLimit {
		for name, entry := range memo.entries {
			if !now.Before(entry.expiresAt) {
				delete(memo.entries, name)
			}
		}
		for name := range memo.entries {
			if len(memo.entries) < visibilityLimit {
				break
			}
			delete(memo.entries, name)
		}
	}
	memo.entries[repository] = visibilityEntry{visibility: visibility, expiresAt: now.Add(visibilityTTL)}
}
