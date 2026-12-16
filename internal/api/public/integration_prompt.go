package public

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"depsilo/internal/prompts"
)

// IntegrationPromptHandler serves the transparent "rewrite this project to use
// Depsilo" prompt that Quick Start renders for users to paste into their coding
// LLM (Claude Code / Cursor / Copilot Chat).
//
// Distinct from DiscoverHandler.AgentPrompt — that prompt configures a
// developer's local machine (`pip config set`, `npm config set`); this one
// rewrites a project's BUILD-time files (Dockerfile / CI / build scripts). It
// deliberately names Depsilo and the URL in generated edits so reviewers can
// trace why package-install traffic changed.
type IntegrationPromptHandler struct {
	served   []string
	isolated bool
}

// NewIntegrationPromptHandler serves the prompt of an instance that serves
// the given ecosystems, by adapter name, as /api/v1/discover reports them.
// The routes of the others answer 404 ECOSYSTEM_NOT_SERVED, and the prompt
// tells the agent to leave them alone.
func NewIntegrationPromptHandler(served []string) *IntegrationPromptHandler {
	return &IntegrationPromptHandler{served: append([]string(nil), served...)}
}

// SetIsolated records that the instance runs in isolated mode. The prompt then
// limits the agent to the Python clients of the activated dependency sets,
// the only packages such an instance serves.
func (h *IntegrationPromptHandler) SetIsolated(isolated bool) {
	h.isolated = isolated
}

// Get returns the rendered prompt as plain text. The {{MIRROR_URL}}
// placeholder is substituted with the request's own scheme+host so the user
// gets a prompt that already references the URL they're looking at.
//
// Optional query param ?url=<override> lets the user pin a specific URL (e.g.
// the internal LAN address when Quick Start is reached via a public DNS name).
// The endpoint is anonymous and the value is written into every instruction
// of the prompt, so only a bare http(s) origin is accepted; anything else is a
// 400 with code INVALID_URL.
//
// Optional query param ?ecosystem=<id> (a Quick Start ecosystem id such as
// "python") limits the prompt to that ecosystem; an unknown id is a 400 that
// lists the accepted ones.
func (h *IntegrationPromptHandler) Get(c *gin.Context) {
	base := c.Query("url")
	if base != "" {
		if err := prompts.ValidateBaseURL(base); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{
				"code":    "INVALID_URL",
				"message": "url " + err.Error() + "; pass the service origin only, for example http://depsilo.example:23333",
			})
			return
		}
	} else {
		base = requestBase(c)
	}

	ecosystem := c.Query("ecosystem")
	var prompt string
	var ok bool
	if h.isolated {
		prompt, ok = prompts.IsolatedIntegrationFor(base, ecosystem)
	} else {
		prompt, ok = prompts.ServedIntegrationFor(base, ecosystem, h.served)
	}
	c.Header("Content-Type", "text/plain; charset=utf-8")
	if !ok {
		c.String(http.StatusBadRequest, "unknown ecosystem %q; use one of: %s\n", ecosystem, strings.Join(prompts.Ecosystems(), ", "))
		return
	}
	c.String(http.StatusOK, prompt)
}
