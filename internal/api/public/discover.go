// Package public serves service discovery, statistics and the agent prompts
// without sign-in, and MCP, live events and the package list to a signed-in
// principal. Answers without a principal must not contain Admin records,
// credentials or operational history.
package public

import (
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"

	"depsilo/internal/api/contract"
	"depsilo/internal/ecosystem"
	"depsilo/internal/prompts"
	"depsilo/internal/requestorigin"
	"depsilo/internal/version"
)

// DiscoverHandler serves a self-describing JSON catalog of the Depsilo service
// (capabilities, ecosystems, endpoints) plus a plain-text agent prompt. Both
// are designed to be reachable without authentication so AI coding agents and
// generic automation can self-bootstrap by hitting two URLs:
//
//	GET /api/v1/discover       — JSON catalog (this file)
//	GET /api/v1/agent-prompt   — copy-paste prompt text (this file)
type DiscoverHandler struct {
	ecosystems    []string
	isolated      bool
	setupRequired func() bool
}

// NewDiscoverHandler builds the handler. The ecosystems slice is the
// canonical "what this instance serves" list from server.go.
func NewDiscoverHandler(ecosystems []string) *DiscoverHandler {
	return &DiscoverHandler{ecosystems: ecosystems}
}

// SetIsolated records that the instance runs in isolated mode: it serves the
// projects of its activated dependency sets on the PyPI route, contacts no
// Upstream, and its ecosystem list is PyPI alone. The catalog and the agent
// prompt then say so.
func (h *DiscoverHandler) SetIsolated(isolated bool) {
	h.isolated = isolated
}

// SetSetupRequired wires the first-run setup state: pending reports whether
// setup still has to be completed. Without it the handler describes a
// configured service.
func (h *DiscoverHandler) SetSetupRequired(pending func() bool) {
	h.setupRequired = pending
}

func (h *DiscoverHandler) setupPending() bool {
	return h.setupRequired != nil && h.setupRequired()
}

// ecosystemPurposes adds human-facing copy to the canonical ecosystem
// catalog; names and routes remain owned by internal/ecosystem.
var ecosystemPurposes = map[string]string{
	"pypi":        "Python — pip, uv, Poetry, PDM",
	"apt":         "Debian / Ubuntu APT packages",
	"npm":         "Node.js — npm, yarn, pnpm, bun",
	"go":          "Go modules (GOPROXY protocol)",
	"cargo":       "Rust crates (sparse index)",
	"maven":       "Java — Maven, Gradle, sbt",
	"rubygems":    "Ruby — gem, bundler",
	"composer":    "PHP — Composer",
	"nuget":       ".NET — NuGet v3 protocol",
	"conda":       "Conda channels",
	"cran":        "R — CRAN packages",
	"alpine":      "Alpine Linux apk packages",
	"helm":        "Kubernetes Helm charts",
	"huggingface": "Hugging Face — models + datasets (hf CLI, transformers, datasets); public files are cached and shared; HF_TOKEN is used only toward huggingface.co, for gated or private repositories",
	"docker":      "OCI / Docker registry mirror (configure the service root)",
}

// isolatedPyPIPurpose replaces PyPI's purpose in isolated mode, where the
// route answers only from the activated dependency sets.
const isolatedPyPIPurpose = "Python — pip, uv, Poetry, PDM, Pipenv; isolated mode: only the projects of the activated dependency sets, every other project answers 404"

// Discover returns the catalog. Stable JSON shape consumed by AI agents.
func (h *DiscoverHandler) Discover(c *gin.Context) {
	c.JSON(http.StatusOK, h.catalog(requestBase(c)))
}

// catalog builds the same service description for HTTP and in-process MCP
// callers. The supplied base is display data only; this function never
// dereferences it.
func (h *DiscoverHandler) catalog(base string) contract.DiscoverResponse {
	ecos := make([]contract.DiscoverEcosystem, 0, len(h.ecosystems))
	for _, name := range h.ecosystems {
		path := "/" + name + "/"
		if definition, ok := ecosystem.Lookup(name); ok {
			path = definition.Route + "/"
		}
		purpose, ok := ecosystemPurposes[name]
		if !ok {
			purpose = name
		}
		if h.isolated && name == "pypi" {
			purpose = isolatedPyPIPurpose
		}
		ecos = append(ecos, contract.DiscoverEcosystem{
			Name:    name,
			Path:    path,
			Purpose: purpose,
		})
	}

	// Package routes serve before first-run setup, from the built-in
	// Upstreams, so agents get the same instructions either way.
	// setup_required only says that no administrator exists yet.
	setupRequired := h.setupPending()
	agentSummary := "Use the bootstrap prompt for local developer-machine settings or the project integration prompt (also on the Quick Start page) for project build/CI edits."
	if h.isolated {
		agentSummary += " This instance runs in isolated mode: it serves only the projects of its activated dependency sets on /pypi/simple/, every other package route answers 503 OFFLINE_NO_UPSTREAM, and it contacts no Upstream."
	}

	return contract.DiscoverResponse{
		Service:       "depsilo",
		Version:       version.Version,
		Commit:        version.Commit,
		Description:   "A self-hosted dependency cache and distribution service.",
		Homepage:      "https://depsilo.com",
		Repository:    "https://github.com/depsilo/depsilo",
		SetupRequired: setupRequired,
		Offline:       h.isolated,
		Ecosystems:    ecos,
		Endpoints: contract.DiscoverEndpoints{
			Health:            "/health",
			Metrics:           "/metrics",
			Discover:          "/api/v1/discover",
			SetupStatus:       "/api/v1/setup/status",
			AgentPrompt:       "/api/v1/agent-prompt",
			IntegrationPrompt: "/api/v1/integration-prompt",
			MCP:               "/mcp",
			PublicStats:       "/api/v1/stats",
			Packages:          "/api/v1/packages",
			EventsStream:      "/api/v1/events/stream",
			AdminLogin:        "/api/v1/auth/login",
			AdminDashboard:    "/api/v1/admin/dashboard",
		},
		EndpointAuthentication: contract.DiscoverEndpointAuthentication{
			MCP:          "Authorization: Bearer <JWT or readonly API token>",
			Packages:     "Authorization: Bearer <JWT or readonly API token>",
			EventsStream: "Authorization: Bearer <JWT or readonly API token>",
		},
		MCP: contract.DiscoverMCP{
			URL:            base + "/mcp",
			Protocol:       "Model Context Protocol (JSON-RPC 2.0 over HTTP)",
			Transport:      "streamable-http",
			Authentication: "Authorization: Bearer <JWT or readonly API token>",
			Summary:        "Authenticate, POST initialize, then tools/list to discover what you can call. depsilo_status is a good first call.",
		},
		AgentSetup: contract.DiscoverAgentSetup{
			PromptURL:                   base + "/api/v1/agent-prompt",
			LocalBootstrapPromptURL:     base + "/api/v1/agent-prompt",
			ProjectIntegrationPromptURL: base + "/api/v1/integration-prompt",
			PortalURL:                   base + "/",
			Summary:                     agentSummary,
			// Stable key from when this guidance was a README section. It now
			// lives in the deployment guide.
			ReadmeAnchor: "https://github.com/depsilo/depsilo/blob/master/docs/deployment.md#ai-coding-agents",
		},
	}
}

// AgentPrompt returns the local developer-machine bootstrap prompt as plain
// text. It is distinct from /api/v1/integration-prompt, which is Quick
// Start's project build/CI integration prompt.
//
// The text is prompts.Bootstrap, which "depsilo init-agent" also renders when
// it cannot reach this endpoint. The operator-facing description is the "AI
// coding agents" section of docs/deployment.md.
// URLs are templated with the request host so deployments behind LB/ingress get
// the correct URL.
func (h *DiscoverHandler) AgentPrompt(c *gin.Context) {
	c.Header("Content-Type", "text/plain; charset=utf-8")
	c.String(http.StatusOK, h.agentPrompt(requestBase(c)))
}

// agentPrompt builds bootstrap guidance without making a request back into the
// service. The base remains visible to the client in every generated command,
// and only the ecosystems this instance serves are listed.
func (h *DiscoverHandler) agentPrompt(base string) string {
	if h.isolated {
		return prompts.BootstrapIsolated(base, mcpToolNames())
	}
	return prompts.Bootstrap(base, h.ecosystems, mcpToolNames())
}

func requestBase(c *gin.Context) string {
	return fmt.Sprintf("%s://%s", requestorigin.Scheme(c.Request), c.Request.Host)
}
