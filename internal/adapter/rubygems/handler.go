// Package rubygems serves the RubyGems protocol. Files pass through
// unchanged; the compact index proves the name, version and publish time
// behind a .gem file name, which is ambiguous on its own.
package rubygems

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/digest"
	"depsilo/internal/upstream"
)

type Handler struct {
	cacheMgr *cache.Manager
	selector upstream.Selector
	proxy    *adapter.TransparentProxy
	cfg      config.CacheConfig
	// provenanceRequired and blocklistCovered each enable compact-index
	// identity resolution for .gem downloads; publish-time provenance is
	// attached whenever the index provides it. The composition root sets
	// provenanceRequired for a positive rubygems release-age threshold, which
	// refuses a gem whose identity the index cannot prove, and
	// blocklistCovered when the known-malicious dataset covers RubyGems,
	// which alone refuses such a gem only for a known-malicious reading of
	// its filename or a snapshot exclusion.
	provenanceRequired bool
	blocklistCovered   bool
	provenanceMemo     *rubygemsProvenanceMemo
}

func New(cacheMgr *cache.Manager, selector upstream.Selector, cfg config.CacheConfig, database *gorm.DB) *Handler {
	proxy := adapter.NewTransparentProxy("rubygems", cacheMgr, selector, database)
	// Members of one group mirror one repository, and gems and quick
	// gemspecs are immutable, so one a member lacks may come from another;
	// the compact index never moves on (packagekey.Classify).
	proxy.RetryMissingArtifacts = true
	return &Handler{
		cacheMgr:       cacheMgr,
		selector:       selector,
		proxy:          proxy,
		cfg:            cfg,
		provenanceMemo: &rubygemsProvenanceMemo{},
	}
}

func (h *Handler) Type() string { return "rubygems" }

// SetProvenanceRequired enables compact-index identity resolution and
// publish-time provenance for .gem downloads, for the minimum-release-age
// gate: a gem whose identity the index cannot prove is refused.
func (h *Handler) SetProvenanceRequired(required bool) {
	h.provenanceRequired = required
}

// SetBlocklistCovered records that the synced known-malicious dataset covers
// RubyGems, so .gem downloads are resolved through the compact index and
// checked against the blocklist; one the index cannot prove is checked by
// every reading of its filename.
func (h *Handler) SetBlocklistCovered(covered bool) {
	h.blocklistCovered = covered
}

func (h *Handler) Register(rg *gin.RouterGroup) {
	rg.GET("/*path", h.handleRequest)
}

func (h *Handler) handleRequest(c *gin.Context) {
	path := adapter.RequestPath(c)
	if path == "" {
		c.Status(http.StatusNotFound)
		return
	}

	cacheKey := CacheKey(path)
	var expect []digest.Digest

	// A .gem download only carries the combined name-version[-platform]
	// filename. When the known-malicious dataset or the release-age gate
	// covers RubyGems, the compact index resolves the exact identity (and its
	// created_at/checksum). When it cannot, the release-age gate refuses the
	// gem; otherwise it is served unless a reading of its filename is
	// known-malicious or snapshot-only mode excludes every reading.
	if packagekey.HasFileType(path, ".gem") {
		repository, file, inGems := packagekey.CutGemPath(path)
		fullName, isGem := strings.CutSuffix(file, ".gem")
		if !inGems || !isGem {
			adapter.RefuseUnidentified(c, "rubygems", "gems/<name>-<version>[-<platform>].gem")
			return
		}
		adapter.BindCacheKey(c, cacheKey)
		var resolution rubygemsResolution
		// The index at the top of the Upstream describes its own gems only, not
		// those of a repository below it.
		if repository == "" && (h.provenanceRequired || h.blocklistCovered) {
			resolution, _ = h.publishedProvenance(c.Request.Context(), fullName)
		}
		if resolution.gem == "" || resolution.version == "" {
			if h.provenanceRequired {
				c.JSON(http.StatusUnavailableForLegalReasons, gin.H{
					"code":    "QUARANTINED",
					"message": "rubygems artifact identity is unavailable; refusing to serve while the minimum-release-age gate covers RubyGems",
				})
				return
			}
			if adapter.UnprovableIdentityGate(c, "rubygems", gemIdentityCandidates(fullName)) {
				return
			}
		} else {
			provenance := adapter.QuarantineProvenance{}
			if resolution.ok {
				provenance = adapter.QuarantineProvenance{
					SourceID:  rubygemsArtifactSourceID(resolution.gem, resolution.version, resolution.cksum),
					PublishAt: resolution.published,
				}
			}
			// The compact index declares the gem's SHA-256: the cache
			// verifies the download against it, and refills a stored copy it
			// contradicts.
			if declared, ok := digest.ParseHex(digest.SHA256, resolution.cksum); ok {
				expect = append(expect, declared)
			}
			if blocked := adapter.QuarantineGateWithProvenance(c, "rubygems", resolution.gem, releaseVersion(resolution, file), provenance); blocked {
				return
			}
		}
	}

	h.proxy.Serve(c, adapter.TransparentPlan{Path: path, CacheKey: cacheKey, Expect: expect})
}
