package pypi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/distribution"
)

// LocalSets is the activated dependency-set view the PyPI route answers ahead
// of its Upstreams. It has no fetch path: everything it serves is retained
// content that an operator activated.
type LocalSets interface {
	ServingView() *distribution.ServingView
	Open(ctx context.Context, object distribution.ServedObject) (io.ReadCloser, error)
}

// localFilePrefix marks served URLs of activated sets inside /files/.
const localFilePrefix = "/_dist/"

const pep691JSON = "application/vnd.pypi.simple.v1+json"

// SetLocalSets makes the handler answer every project that an active set
// contains from the active sets alone. With offline, a project no active set
// contains, and any other file, is answered 404 without contacting an
// Upstream.
func (h *Handler) SetLocalSets(local LocalSets, offline bool) {
	h.local = local
	h.offline = offline
}

// servingView is empty when distribution is disabled, so isolated mode then
// serves no project at all rather than failing.
func (h *Handler) servingView() *distribution.ServingView {
	if h.local == nil {
		return &distribution.ServingView{}
	}
	return h.local.ServingView()
}

func wantsJSON(c *gin.Context) bool {
	return strings.Contains(strings.ToLower(c.GetHeader("Accept")), pep691JSON)
}

// serveLocalProjectList answers /simple/ in isolated mode with the projects of
// the active sets.
func (h *Handler) serveLocalProjectList(c *gin.Context) {
	projects := h.servingView().Projects()
	if wantsJSON(c) {
		type project struct {
			Name string `json:"name"`
		}
		body := struct {
			Meta     map[string]string `json:"meta"`
			Projects []project         `json:"projects"`
		}{Meta: map[string]string{"api-version": "1.1"}, Projects: make([]project, 0, len(projects))}
		for _, name := range projects {
			body.Projects = append(body.Projects, project{Name: name})
		}
		c.Header("Content-Type", pep691JSON)
		c.JSON(http.StatusOK, body)
		return
	}
	var page strings.Builder
	page.WriteString("<!DOCTYPE html>\n<html><head><meta name=\"pypi:repository-version\" content=\"1.1\"><title>Simple index</title></head><body>\n")
	for _, name := range projects {
		fmt.Fprintf(&page, "<a href=\"%s%s/simple/%s/\">%s</a><br/>\n", adapter.BaseURL(c), h.pathPrefix, name, name)
	}
	page.WriteString("</body></html>\n")
	c.Data(http.StatusOK, "text/html; charset=utf-8", []byte(page.String()))
}

// serveLocalProject answers a project page from the active sets. It reports
// false when no active set contains the project.
func (h *Handler) serveLocalProject(c *gin.Context, pkg string) bool {
	files, ok := h.servingView().Project(pkg)
	if !ok {
		return false
	}
	start := time.Now()
	project := files[0].Project
	base := adapter.BaseURL(c) + h.pathPrefix + "/files" + localFilePrefix
	fileURL := func(f distribution.ServedFile) string {
		return base + f.SetID + "/" + f.SHA256 + "/" + f.Filename
	}
	var body []byte
	contentType := "text/html; charset=utf-8"
	if wantsJSON(c) {
		type jsonFile struct {
			Filename       string            `json:"filename"`
			URL            string            `json:"url"`
			Hashes         map[string]string `json:"hashes"`
			RequiresPython string            `json:"requires-python,omitempty"`
			CoreMetadata   any               `json:"core-metadata"`
			DistInfo       any               `json:"dist-info-metadata"`
			Size           int64             `json:"size"`
		}
		page := struct {
			Meta     map[string]string `json:"meta"`
			Name     string            `json:"name"`
			Files    []jsonFile        `json:"files"`
			Versions []string          `json:"versions"`
		}{Meta: map[string]string{"api-version": "1.1"}, Name: project, Files: []jsonFile{}, Versions: []string{}}
		seen := map[string]bool{}
		for _, f := range files {
			var metadata any = false
			if f.Metadata != nil {
				metadata = map[string]string{"sha256": f.Metadata.SHA256}
			}
			page.Files = append(page.Files, jsonFile{
				Filename: f.Filename, URL: fileURL(f), Hashes: map[string]string{"sha256": f.SHA256},
				RequiresPython: f.RequiresPython, CoreMetadata: metadata, DistInfo: metadata, Size: f.Size,
			})
			if !seen[f.Version] {
				seen[f.Version] = true
				page.Versions = append(page.Versions, f.Version)
			}
		}
		encoded, err := json.Marshal(page)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"code": "INTERNAL_ERROR", "message": "render index"})
			return true
		}
		body, contentType = encoded, pep691JSON
	} else {
		var page strings.Builder
		fmt.Fprintf(&page, "<!DOCTYPE html>\n<html><head><meta name=\"pypi:repository-version\" content=\"1.1\"><title>Links for %s</title></head><body>\n<h1>Links for %s</h1>\n", project, project)
		for _, f := range files {
			fmt.Fprintf(&page, "<a href=\"%s#sha256=%s\"", html.EscapeString(fileURL(f)), f.SHA256)
			if f.RequiresPython != "" {
				fmt.Fprintf(&page, " data-requires-python=\"%s\"", html.EscapeString(f.RequiresPython))
			}
			if f.Metadata != nil {
				fmt.Fprintf(&page, " data-dist-info-metadata=\"sha256=%s\" data-core-metadata=\"sha256=%s\"", f.Metadata.SHA256, f.Metadata.SHA256)
			}
			fmt.Fprintf(&page, ">%s</a><br/>\n", html.EscapeString(f.Filename))
		}
		page.WriteString("</body></html>\n")
		body = []byte(page.String())
	}
	c.Data(http.StatusOK, contentType, body)
	adapter.LogAccess(c.Request.Context(), h.db, h.adapterID, c.Request.Method, IndexCacheKey(h.cacheIdentity(), project), true, localSource(files[0]), time.Since(start), http.StatusOK, c.ClientIP(), int64(len(body)))
	return true
}

func localSource(f distribution.ServedFile) string {
	return "distribution:" + f.SetName + "@" + f.SetRevision
}

// serveLocalFile answers /files/_dist/<set>/<sha256>/<filename>[.metadata].
func (h *Handler) serveLocalFile(c *gin.Context, filepath string) {
	parts := strings.Split(strings.TrimPrefix(filepath, localFilePrefix), "/")
	if len(parts) != 3 {
		c.JSON(http.StatusNotFound, gin.H{"code": "NOT_FOUND", "message": "invalid dependency-set file reference"})
		return
	}
	file, ok := h.servingView().File(parts[0], parts[1])
	if !ok {
		c.JSON(http.StatusNotFound, gin.H{"code": "DISTRIBUTION_SET_INACTIVE", "message": "this file is not served by an active dependency set; fetch the project index again"})
		return
	}
	object := file.ServedObject
	switch parts[2] {
	case file.Filename:
		adapter.BindIdentity(c, h.adapterID, packagekey.CanonicalPyPIName(file.Project), file.Version)
	case file.Filename + ".metadata":
		if file.Metadata == nil {
			c.JSON(http.StatusNotFound, gin.H{"code": "NOT_FOUND", "message": "the dependency set has no core metadata for this wheel"})
			return
		}
		object = *file.Metadata
	default:
		c.JSON(http.StatusNotFound, gin.H{"code": "NOT_FOUND", "message": "invalid dependency-set file reference"})
		return
	}
	// The operator vouched for the set, so the release-age gate exempts it;
	// the known-malicious blocklist, snapshot-only mode and package rules
	// still apply. A sidecar shares the decision of its wheel.
	provenance := adapter.QuarantineProvenance{SourceID: localSource(file), Kind: adapter.ProvenanceKindDependencySet}
	if adapter.QuarantineGateWithProvenance(c, h.adapterID, file.Project, file.Version, provenance) {
		return
	}
	if adapter.PackageRuleGate(c, h.adapterID, file.Project, file.Version) {
		return
	}
	start := time.Now()
	cacheKey := FileCacheKey(h.cacheIdentity(), filepath)
	reader, err := h.local.Open(c.Request.Context(), object)
	if err != nil {
		status, code, message := http.StatusServiceUnavailable, "DISTRIBUTION_STORAGE_UNAVAILABLE", "retained dependency-set storage is unavailable"
		if errors.Is(err, distribution.ErrIncomplete) || errors.Is(err, distribution.ErrIntegrity) {
			status, code, message = http.StatusInternalServerError, "DISTRIBUTION_CONTENT_INVALID", "retained content is missing or does not match its SHA-256; run depsilo distribution verify"
		}
		zap.L().Error("distribution: cannot open served object", zap.String("set_id", file.SetID), zap.String("filename", parts[2]), zap.Error(err))
		adapter.LogAccess(c.Request.Context(), h.db, h.adapterID, c.Request.Method, cacheKey, true, localSource(file), time.Since(start), status, c.ClientIP(), 0)
		c.JSON(status, gin.H{"code": code, "message": message})
		return
	}
	defer reader.Close()
	c.Header("Content-Type", "application/octet-stream")
	c.Header("Content-Length", fmt.Sprintf("%d", object.Size))
	c.Status(http.StatusOK)
	// A failure ends the body short of Content-Length, so the client sees a
	// truncated transfer instead of a complete corrupt file.
	written, copyErr := io.Copy(c.Writer, reader)
	if copyErr != nil {
		zap.L().Warn("distribution: served object ended early", zap.String("set_id", file.SetID), zap.String("filename", parts[2]), zap.Error(copyErr))
	}
	adapter.LogAccessDelivery(c.Request.Context(), h.db, h.adapterID, c.Request.Method, cacheKey, true, localSource(file), time.Since(start), http.StatusOK, c.ClientIP(), written, copyErr)
}

func (h *Handler) offlineNotFound(c *gin.Context) {
	c.JSON(http.StatusNotFound, gin.H{"code": "NOT_FOUND", "message": "isolated mode serves only projects in active dependency sets"})
}
