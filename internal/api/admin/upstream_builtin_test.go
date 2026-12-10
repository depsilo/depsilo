package admin

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"

	"depsilo/internal/api/contract"
	"depsilo/internal/db"
	"depsilo/internal/middleware"
	"depsilo/internal/upstream"
)

// builtinUpstreamRouter serves the Upstream routes of an instance whose APT
// and Hugging Face Upstreams are the built-ins.
func builtinUpstreamRouter(t *testing.T) (*upstream.Registry, *gin.Engine) {
	t.Helper()
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "builtin-upstreams.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	result, err := upstream.ReconcileBootstrap(database, []upstream.SeedSource{
		{Ecosystem: "apt", Builtin: true},
		{Ecosystem: "huggingface", Builtin: true},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	registry, err := upstream.NewRegistry(database, result.ActiveEcosystems)
	if err != nil {
		t.Fatal(err)
	}
	handler := NewUpstreamHandler(registry)
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set(middleware.ContextKeyPrincipal, middleware.Principal{ID: 1, Username: "operator", Role: "admin", Enabled: true, AuthMethod: middleware.AuthMethodJWT, CanWrite: true})
		c.Next()
	})
	router.GET("/upstreams", handler.List)
	router.POST("/upstreams", handler.Create)
	router.DELETE("/upstreams/:id", handler.Delete)
	router.POST("/upstreams/:id/check", handler.Check)
	router.POST("/upstreams/restore-builtin", handler.RestoreBuiltin)
	return registry, router
}

func listUpstreams(t *testing.T, router http.Handler) map[string]contract.AdminUpstream {
	t.Helper()
	w := performJSON(router, http.MethodGet, "/upstreams", "")
	if w.Code != http.StatusOK {
		t.Fatalf("list = %d %s", w.Code, w.Body.String())
	}
	var list contract.AdminUpstreamListResponse
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	out := make(map[string]contract.AdminUpstream, len(list.Items))
	for _, item := range list.Items {
		out[item.AdapterType+"/"+item.Name] = item
	}
	return out
}

func TestAdminUpstreamsReportScopesTrustBuiltinsAndUse(t *testing.T) {
	_, router := builtinUpstreamRouter(t)
	items := listUpstreams(t, router)
	debian := items["apt/debian"]
	if !debian.Builtin || !debian.Official || len(debian.Repos) != 2 || debian.Repos[0] != "debian" {
		t.Fatalf("apt/debian = %+v", debian)
	}
	if tuna := items["apt/tuna"]; tuna.Official || tuna.Repos == nil || len(tuna.Repos) != 0 || !tuna.InUse {
		t.Fatalf("apt/tuna = %+v, want an unscoped mirror in use with repos []", tuna)
	}
	if hub := items["huggingface/official"]; !hub.ForwardCredentials || !hub.Official {
		t.Fatalf("huggingface/official = %+v", hub)
	}
	if mirror := items["huggingface/hf-mirror"]; mirror.ForwardCredentials || mirror.Official {
		t.Fatalf("huggingface/hf-mirror = %+v", mirror)
	}
}

func TestAdminUpstreamMutationsAcceptScopesAndTrust(t *testing.T) {
	_, router := builtinUpstreamRouter(t)
	w := performJSON(router, http.MethodPost, "/upstreams", `{"adapter_type":"apt","name":"campus","url":"https://apt.campus.example","priority":10,"probe_mode":"active","probe_interval":"30m","repos":["ubuntu"]}`)
	if w.Code != http.StatusCreated {
		t.Fatalf("create scoped APT = %d %s", w.Code, w.Body.String())
	}
	var created contract.AdminUpstream
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil || len(created.Repos) != 1 || created.Builtin {
		t.Fatalf("created = %+v, %v", created, err)
	}
	w = performJSON(router, http.MethodPost, "/upstreams", `{"adapter_type":"huggingface","name":"team-hub","url":"https://hf.team.example","priority":10,"probe_mode":"active","probe_interval":"30m","forward_credentials":true}`)
	if w.Code != http.StatusCreated {
		t.Fatalf("create trusted Hugging Face upstream = %d %s", w.Code, w.Body.String())
	}
	for _, body := range []string{
		`{"adapter_type":"apt","name":"bad","url":"https://apt.example","priority":10,"probe_mode":"active","probe_interval":"30m","forward_credentials":true}`,
		`{"adapter_type":"huggingface","name":"bad","url":"http://hf.example","priority":10,"probe_mode":"active","probe_interval":"30m","forward_credentials":true}`,
		`{"adapter_type":"huggingface","name":"bad","url":"https://hf.example","priority":10,"probe_mode":"active","probe_interval":"30m","repos":["debian"]}`,
	} {
		if w := performJSON(router, http.MethodPost, "/upstreams", body); w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("misplaced field %s = %d %s, want 422", body, w.Code, w.Body.String())
		}
	}
	for _, body := range []string{
		`{"adapter_type":"apt","name":"bad","url":"https://apt.example","priority":10,"probe_mode":"active","probe_interval":"30m","repos":"debian"}`,
		`{"adapter_type":"huggingface","name":"bad","url":"https://hf.example","priority":10,"probe_mode":"active","probe_interval":"30m","forward_credentials":"yes"}`,
	} {
		if w := performJSON(router, http.MethodPost, "/upstreams", body); w.Code != http.StatusBadRequest {
			t.Fatalf("mistyped field %s = %d %s, want 400", body, w.Code, w.Body.String())
		}
	}
}

func TestAdminRestoresDeletedBuiltins(t *testing.T) {
	_, router := builtinUpstreamRouter(t)
	mirror := listUpstreams(t, router)["huggingface/hf-mirror"]
	if w := performJSON(router, http.MethodDelete, "/upstreams/"+itoa(mirror.ID), ""); w.Code != http.StatusOK {
		t.Fatalf("delete = %d %s", w.Code, w.Body.String())
	}
	if _, ok := listUpstreams(t, router)["huggingface/hf-mirror"]; ok {
		t.Fatal("the deleted built-in is still listed")
	}
	w := performJSON(router, http.MethodPost, "/upstreams/restore-builtin", `{"adapter_type":"huggingface"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("restore = %d %s", w.Code, w.Body.String())
	}
	var restored contract.AdminUpstreamListResponse
	if err := json.Unmarshal(w.Body.Bytes(), &restored); err != nil || restored.Total != 2 {
		t.Fatalf("restored = %+v, %v", restored, err)
	}
	if w := performJSON(router, http.MethodPost, "/upstreams/restore-builtin", `{"adapter_type":"npm"}`); w.Code != http.StatusConflict {
		t.Fatalf("restore of an inactive ecosystem = %d %s, want 409", w.Code, w.Body.String())
	}
	if w := performJSON(router, http.MethodPost, "/upstreams/restore-builtin", `{}`); w.Code != http.StatusBadRequest {
		t.Fatalf("restore without an ecosystem = %d %s, want 400", w.Code, w.Body.String())
	}
}

func itoa(id uint) string {
	encoded, _ := json.Marshal(id)
	return string(encoded)
}
