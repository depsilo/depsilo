package adapter_test

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/adapter/cran"
	"depsilo/internal/adapter/maven"
	"depsilo/internal/adapter/rubygems"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/upstream"
)

// Members of one group mirror one repository; an immutable artifact that the
// leading member lacks comes from another member, while metadata never mixes
// two members' snapshots.
func TestArtifactsMoveOnAfterA404AndMetadataDoesNot(t *testing.T) {
	gin.SetMode(gin.TestMode)
	type factory func(*cache.Manager, upstream.Selector, config.CacheConfig, *gorm.DB) interface{ Register(*gin.RouterGroup) }
	for _, test := range []struct {
		ecosystem, artifact, metadata string
		build                         factory
	}{
		{"maven", "org/example/demo/1.0/demo-1.0.jar", "org/example/demo/maven-metadata.xml", func(m *cache.Manager, s upstream.Selector, c config.CacheConfig, d *gorm.DB) interface{ Register(*gin.RouterGroup) } {
			return maven.New(m, s, c, d)
		}},
		{"rubygems", "gems/rake-13.2.1.gem", "info/rake", func(m *cache.Manager, s upstream.Selector, c config.CacheConfig, d *gorm.DB) interface{ Register(*gin.RouterGroup) } {
			return rubygems.New(m, s, c, d)
		}},
		{"rubygems", "quick/Marshal.4.8/rake-13.2.1.gemspec.rz", "versions", func(m *cache.Manager, s upstream.Selector, c config.CacheConfig, d *gorm.DB) interface{ Register(*gin.RouterGroup) } {
			return rubygems.New(m, s, c, d)
		}},
		{"cran", "src/contrib/dplyr_1.1.4.tar.gz", "src/contrib/PACKAGES", func(m *cache.Manager, s upstream.Selector, c config.CacheConfig, d *gorm.DB) interface{ Register(*gin.RouterGroup) } {
			return cran.New(m, s, c, d)
		}},
	} {
		t.Run(test.ecosystem+"/"+test.artifact, func(t *testing.T) {
			lagging := httptest.NewServer(http.NotFoundHandler())
			defer lagging.Close()
			complete := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte("complete"))
			}))
			defer complete.Close()
			pool, err := upstream.NewPoolFromRecords([]db.UpstreamRecord{
				{ID: 1, AdapterType: test.ecosystem, Name: "lagging", URL: lagging.URL, Priority: 10, ProbeMode: "passive", Healthy: true, SuccessRate: 1},
				{ID: 2, AdapterType: test.ecosystem, Name: "complete", URL: complete.URL, Priority: 10, ProbeMode: "passive", Healthy: true, SuccessRate: 1},
			})
			if err != nil {
				t.Fatal(err)
			}
			manager, database, _ := adaptertest.NewManager(t, 72*time.Hour)
			handler := test.build(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{TTLIndex: time.Minute, TTLBlob: time.Hour}, database)
			router := gin.New()
			handler.Register(router.Group("/" + test.ecosystem))

			artifact := httptest.NewRecorder()
			router.ServeHTTP(artifact, httptest.NewRequest(http.MethodGet, "/"+test.ecosystem+"/"+test.artifact, nil))
			if artifact.Code != http.StatusOK || artifact.Body.String() != "complete" {
				t.Fatalf("artifact = %d %q, want the complete member's copy", artifact.Code, artifact.Body.String())
			}
			metadata := httptest.NewRecorder()
			router.ServeHTTP(metadata, httptest.NewRequest(http.MethodGet, "/"+test.ecosystem+"/"+test.metadata, nil))
			if metadata.Code != http.StatusNotFound {
				t.Fatalf("metadata = %d %q, want the leading member's 404", metadata.Code, metadata.Body.String())
			}
		})
	}
}
