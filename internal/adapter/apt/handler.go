// Package apt serves APT repositories. Files pass through unchanged, because
// InRelease and Release.gpg sign the exact bytes.
package apt

import (
	"strings"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/upstream"
)

// Handler implements the APT adapter.
// APT responses are fully passthrough — no content modification — to preserve GPG signatures.
type Handler struct {
	proxy *adapter.TransparentProxy
	cfg   config.CacheConfig
	// views narrows selection to the members that serve one repository;
	// nil when the selector cannot (every member is then eligible).
	views repoViews
}

// repoViews is the part of upstream.PassiveRecoverySelector the handler
// uses to keep a request on the members that serve its repository.
type repoViews interface {
	View(include, prefer func(*upstream.Upstream) bool) *upstream.PassiveRecoverySelector
}

func New(cacheMgr *cache.Manager, selector upstream.Selector, cfg config.CacheConfig, database *gorm.DB) *Handler {
	proxy := adapter.NewTransparentProxy("apt", cacheMgr, selector, database)
	// Archive mirrors carry identical pool files, which apt verifies against
	// the Packages hashes of the signed Release.
	proxy.RetryMissingArtifacts = true
	views, _ := selector.(repoViews)
	return &Handler{proxy: proxy, cfg: cfg, views: views}
}

func (h *Handler) Type() string { return "apt" }

func (h *Handler) Register(rg *gin.RouterGroup) {
	rg.GET("/:repo/dists/*filepath", h.handleRequest)
	rg.GET("/:repo/pool/*filepath", h.handleRequest)
}

func (h *Handler) handleRequest(c *gin.Context) {
	repo := c.Param("repo")
	filepath := c.Param("filepath")

	// Build the full upstream path: /{repo}/dists/{filepath} or /{repo}/pool/{filepath}
	// Gin strips the matched prefix, so we reconstruct from the full URL path
	fullPath := c.Request.URL.Path
	// Remove the /apt prefix to get the upstream path
	upstreamPath := fullPath[len("/apt"):]

	cacheKey := CacheKey(repo, upstreamPath)

	adapter.BindCacheKey(c, cacheKey)
	if h.refuse(c, upstreamPath, cacheKey) {
		return
	}

	plan := adapter.TransparentPlan{
		Path:               upstreamPath,
		CacheKey:           cacheKey,
		DefaultContentType: detectContentType(filepath),
		NotServedCode:      "APT_REPOSITORY_NOT_SERVED",
	}
	if h.views != nil {
		// Members may serve only some repositories, such as the official
		// Debian and Ubuntu sources. The view survives the cache fill's
		// detached context; cache keys stay as they are.
		plan.Selector = h.views.View(func(member *upstream.Upstream) bool { return member.ServesRepo(repo) }, nil)
	}
	h.proxy.Serve(c, plan)
}

// refuse applies the quarantine gate to the files of packages: every file
// below pool/, and the installer packages below dists/. APT has no release age
// and no known-malicious dataset, so only snapshot-only mode decides here. It
// knows binary packages under the name and version of their file name, and
// source packages not at all.
func (h *Handler) refuse(c *gin.Context, path, cacheKey string) bool {
	isBinary := packagekey.HasFileType(path, ".deb", ".udeb", ".ddeb")
	if !isBinary && !strings.HasPrefix(c.FullPath(), "/apt/:repo/pool/") {
		return false
	}
	name, version := packagekey.ExtractName("apt", cacheKey), packagekey.ExtractVersion("apt", cacheKey)
	if isBinary && name == "" {
		adapter.RefuseUnidentified(c, "apt", "pool/, as <package>_<version>_<architecture>.deb")
		return true
	}
	return adapter.UnprovableIdentityGate(c, "apt", []adapter.PackageIdentity{{Package: name, Version: version}})
}

func detectContentType(path string) string {
	switch {
	case len(path) > 4 && path[len(path)-4:] == ".deb":
		return "application/vnd.debian.binary-package"
	case len(path) > 3 && path[len(path)-3:] == ".gz":
		return "application/gzip"
	case len(path) > 3 && path[len(path)-3:] == ".xz":
		return "application/x-xz"
	default:
		return "application/octet-stream"
	}
}

// Ensure compile-time interface compliance.
var _ interface{ Type() string } = (*Handler)(nil)
