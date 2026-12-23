package composer

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/tamper"
	"depsilo/internal/upstream"
)

// Two releases of one commit are two artifacts to the hash ledger, by which
// an SBOM finds the hash of each. However a request spells the version, it
// reaches the release's one cache entry.
func TestReleasesOfOneReferenceKeepTheirOwnHash(t *testing.T) {
	gin.SetMode(gin.TestMode)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/p2/acme/demo.json":
			release := func(version, normalized string) map[string]any {
				return map[string]any{
					"version": version, "version_normalized": normalized,
					"dist": map[string]any{"url": "http://" + r.Host + "/demo.zip", "type": "zip", "reference": "ref1"},
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"packages": map[string]any{
				"acme/demo": []any{release("v1.0.0", "1.0.0.0"), release("v1.0.0-RC1", "1.0.0.0-RC1")},
			}})
		case "/demo.zip":
			_, _ = io.WriteString(w, "zip-bytes")
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)

	manager, database, _ := adaptertest.NewManager(t)
	manager.SetTamperRecorder(tamper.NewRecorder(database, tamper.Options{Baselines: true}))
	pool, err := upstream.NewPool([]config.UpstreamConfig{{Name: "mock", URL: server.URL, Priority: 1, ProbeMode: "passive"}})
	if err != nil {
		t.Fatal(err)
	}
	router := gin.New()
	New(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{MetadataTTL: time.Hour}, database).
		Register(router.Group("/composer"))

	for _, version := range []string{"1.0.0.0", "1.0.0.0-RC1", "1.0.0.0", "any-other-spelling"} {
		response := requestComposerDist(t, router, "/composer/dist/acme/demo/"+version+"/ref1.zip")
		if response.Code != http.StatusOK || response.Body.String() != "zip-bytes" {
			t.Fatalf("%s: status=%d body=%q", version, response.Code, response.Body.String())
		}
	}

	var records []db.TamperRecord
	if err := database.Order("version").Find(&records).Error; err != nil {
		t.Fatal(err)
	}
	if len(records) != 2 {
		t.Fatalf("hash records = %+v, want one per release", records)
	}
	for index, want := range []string{"v1.0.0", "v1.0.0-RC1"} {
		record := records[index]
		if record.Package != "acme/demo" || record.Version != want || record.SHA256 == "" {
			t.Errorf("record %d = %+v, want acme/demo %s with a hash", index, record, want)
		}
	}
}
