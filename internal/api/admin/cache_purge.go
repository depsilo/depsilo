package admin

import (
	"context"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/api/contract"
	"depsilo/internal/audit"
	"depsilo/internal/cache"
	"depsilo/internal/db"
	"depsilo/internal/packagepolicy"
)

const maxPurgePackageNameLength = 256

// packagePurger is the part of the cache manager a purge needs.
type packagePurger interface {
	InvalidatePackage(ctx context.Context, adapterType, packageName string) (cache.PackageInvalidationResult, error)
	MarkRevalidateParents(keys []string)
}

// SetPackagePurger enables POST /admin/cache/packages/purge for the given
// served ecosystems (adapter types such as "pypi" and "extra:<name>").
func (h *CacheHandler) SetPackagePurger(purger packagePurger, ecosystems []string) {
	h.purger = purger
	h.purgeable = make(map[string]bool, len(ecosystems))
	for _, ecosystem := range ecosystems {
		h.purgeable[ecosystem] = true
	}
}

// PurgePackage removes every cached object of one package: its versions,
// files and metadata. It is the operator's way to drop bytes the cache keeps
// on purpose (immutable artifacts never expire), for example after an
// upstream republished a file. The next request fetches it again, and a
// cascade parent is asked to revalidate its own copy for a day.
func (h *CacheHandler) PurgePackage(c *gin.Context) {
	if h.purger == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": "CACHE_UNAVAILABLE", "message": "package purge is unavailable"})
		return
	}
	var request contract.CachePurgeRequest
	if err := c.ShouldBindJSON(&request); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": "body must be {\"ecosystem\": ..., \"package\": ...}"})
		return
	}
	ecosystem := strings.TrimSpace(request.Ecosystem)
	pkg := strings.TrimSpace(request.Package)
	if !h.purgeable[ecosystem] {
		// Name the ecosystems it can purge: an extra index is extra:<name>,
		// which a caller cannot guess from the index's route.
		served := slices.Sorted(maps.Keys(h.purgeable))
		c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": "ecosystem is not served by this instance; it serves " + strings.Join(served, ", ")})
		return
	}
	if !validPurgePackageName(ecosystem, pkg) {
		c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": "package name is invalid"})
		return
	}

	result, err := h.purger.InvalidatePackage(c.Request.Context(), ecosystem, pkg)
	if err != nil && result.Entries == 0 {
		zap.L().Error("purge cached package", zap.String("ecosystem", ecosystem), zap.String("package", pkg), zap.Error(err))
		h.auditPurge(c, ecosystem, pkg, http.StatusInternalServerError)
		c.JSON(http.StatusInternalServerError, gin.H{"code": "CACHE_PURGE_FAILED", "message": "the package could not be purged"})
		return
	}
	h.purger.MarkRevalidateParents(result.Keys)
	if err != nil {
		zap.L().Warn("purge cached package was incomplete", zap.String("ecosystem", ecosystem), zap.String("package", pkg), zap.Error(err))
	}
	// SafeToRestore is false while some cached object may still be served;
	// purging again finishes the job.
	message := "purged"
	if !result.SafeToRestore {
		message = "partially purged"
	}
	h.auditPurge(c, ecosystem, pkg, http.StatusOK)
	c.JSON(http.StatusOK, contract.CachePurgeResponse{
		Message: message, Entries: result.Entries, SafeToRestore: result.SafeToRestore,
	})
}

// validPurgePackageName accepts a name the ecosystem's package dialect
// accepts; ecosystems without a dialect take any short printable name.
func validPurgePackageName(ecosystem, name string) bool {
	if name == "" || len(name) > maxPurgePackageNameLength {
		return false
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return false
		}
	}
	if dialect, err := packagepolicy.DialectFor(packagekey.RecordedNameEcosystem(ecosystem)); err == nil {
		if _, err := dialect.NormalizePackageName(name); err != nil {
			return false
		}
	}
	return true
}

func (h *CacheHandler) auditPurge(c *gin.Context, ecosystem, pkg string, status int) {
	if h.db == nil {
		return
	}
	userAgent := c.Request.UserAgent()
	if len(userAgent) > 256 {
		userAgent = userAgent[:256]
	}
	entry := db.AuditLog{
		Action: "cache_purge", Ecosystem: ecosystem, PackageName: pkg,
		ClientIP: c.ClientIP(), UserAgent: userAgent, StatusCode: status, CreatedAt: time.Now().UTC(),
	}
	if err := audit.AppendAuditRows(c.Request.Context(), h.db, []db.AuditLog{entry}); err != nil {
		zap.L().Warn("cache purge: write audit entry", zap.Error(err))
	}
}
