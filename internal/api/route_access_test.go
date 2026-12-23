package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/snapshot"
)

const routeAccessGolden = "testdata/routes.golden"

// routeAccessLevels names what a route's middleware chain asks of the caller.
// A chain that is not listed fails the test, so a new guard or a guard in the
// wrong order needs a deliberate entry here. "public" means that no middleware
// guards the route; the compiler-cache handlers check their own credentials.
var routeAccessLevels = map[string]string{
	"":                           "public",
	"OptionalLogoutPrincipal":    "public+optional-session",
	"JWTOnly":                    "session",
	"Authenticate":               "authenticated",
	"Authenticate ReadRequired":  "read",
	"Authenticate WriteRequired": "write",
	"Authenticate ReadRequired AdminRoleRequired":                               "read+admin",
	"Authenticate ReadRequired AdminRoleRequired CredentialManagementRequired":  "read+admin+local-credentials",
	"Authenticate WriteRequired AdminRoleRequired":                              "write+admin",
	"Authenticate WriteRequired CredentialManagementRequired":                   "write+local-credentials",
	"Authenticate WriteRequired AdminRoleRequired CredentialManagementRequired": "write+admin+local-credentials",
}

type registeredRoute struct {
	method, path string
	guards       []string
}

// registeredRoutes registers every route and reports the middleware in front
// of each handler. The first middleware ends the request, so neither a guard
// nor a handler runs.
func registeredRoutes(t *testing.T) []registeredRoute {
	t.Helper()
	cfg := &config.Config{Auth: config.AuthConfig{JWTSecret: authTestJWTSecret}}
	database := newAPIAuthTestDB(t)
	router := gin.New()
	var chain []string
	var matched string
	router.Use(func(c *gin.Context) {
		chain, matched = c.HandlerNames(), c.FullPath()
		c.Abort()
	})
	RegisterRoutes(router, Deps{
		LifecycleContext: context.Background(),
		DB:               database,
		Config:           cfg,
		ConfigStore:      config.NewStore(filepath.Join(t.TempDir(), "config.toml"), cfg, zap.NewAtomicLevel()),
		EventBus:         cache.NewEventBus(),
		// Routes that depend on an optional dependency are listed too.
		SnapshotStore: snapshot.NewStore(database),
	})

	var routes []registeredRoute
	for _, route := range router.Routes() {
		chain, matched = nil, ""
		target := strings.NewReplacer(":", "", "*", "").Replace(route.Path)
		router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(route.Method, target, nil))
		if matched != route.Path || len(chain) < 2 {
			t.Fatalf("%s %s: request for %s matched %q with chain %v", route.Method, route.Path, target, matched, chain)
		}
		guards := make([]string, 0, len(chain)-2)
		for _, name := range chain[1 : len(chain)-1] {
			guards = append(guards, middlewareName(name))
		}
		routes = append(routes, registeredRoute{route.Method, route.Path, guards})
	}
	slices.SortFunc(routes, func(a, b registeredRoute) int {
		return strings.Compare(a.path+" "+a.method, b.path+" "+b.method)
	})
	return routes
}

var closureSuffix = regexp.MustCompile(`(\.func\d+|\.\d+)+$`)

// middlewareName reduces the runtime name of a middleware closure to the name
// of its constructor. The compiler inserts the caller's name when it inlines
// the constructor: middleware.Authenticate.func1 or
// api.RegisterRoutes.Authenticate.func3.
func middlewareName(runtimeName string) string {
	name := closureSuffix.ReplaceAllString(runtimeName, "")
	return name[strings.LastIndexByte(name, '.')+1:]
}

// TestRouteAccessTable compares every registered route and the access it
// requires with testdata/routes.golden, which is also the index of the HTTP
// API. Run it with DEPSILO_UPDATE_GENERATED=1 to rewrite the file, and review
// the access level of each changed line.
func TestRouteAccessTable(t *testing.T) {
	var table strings.Builder
	for _, route := range registeredRoutes(t) {
		access, known := routeAccessLevels[strings.Join(route.guards, " ")]
		if !known {
			t.Errorf("%s %s: middleware chain %v has no access level in routeAccessLevels", route.method, route.path, route.guards)
			continue
		}
		table.WriteString(route.method + " " + route.path + " " + access + "\n")
	}
	if t.Failed() {
		return
	}
	if os.Getenv("DEPSILO_UPDATE_GENERATED") == "1" {
		if err := os.WriteFile(routeAccessGolden, []byte(table.String()), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	golden, err := os.ReadFile(routeAccessGolden)
	if err != nil {
		t.Fatal(err)
	}
	want := strings.Split(string(golden), "\n")
	got := strings.Split(table.String(), "\n")
	for _, line := range got {
		if !slices.Contains(want, line) {
			t.Errorf("registered, not in %s: %s", routeAccessGolden, line)
		}
	}
	for _, line := range want {
		if !slices.Contains(got, line) {
			t.Errorf("in %s, not registered: %s", routeAccessGolden, line)
		}
	}
}

// TestRouteAccessRules holds the rules that a rewritten table must still meet.
func TestRouteAccessRules(t *testing.T) {
	// A POST that only evaluates its body, and a GET that signs with the
	// instance transfer key.
	readsWithoutGET := []string{"POST /api/v1/admin/rules/test"}
	getsNeedingWrite := []string{"GET /api/v1/admin/distribution/sets/:id/bundle"}

	for _, route := range registeredRoutes(t) {
		name := route.method + " " + route.path
		// docs/compatibility.md: every /api route is versioned, once.
		if strings.HasPrefix(route.path, "/api") &&
			(!strings.HasPrefix(route.path, "/api/v1/") || strings.HasPrefix(route.path, "/api/v1/api")) {
			t.Errorf("%s is not directly under /api/v1", name)
		}
		if !strings.HasPrefix(route.path, "/api/v1/admin/") {
			continue
		}
		read := slices.Contains(route.guards, "ReadRequired")
		write := slices.Contains(route.guards, "WriteRequired")
		switch {
		case read == write:
			t.Errorf("%s needs exactly one of ReadRequired and WriteRequired, has %v", name, route.guards)
		case read && route.method != http.MethodGet && !slices.Contains(readsWithoutGET, name):
			t.Errorf("%s changes state with the read capability", name)
		case write && route.method == http.MethodGet && !slices.Contains(getsNeedingWrite, name):
			t.Errorf("%s reads with the write capability", name)
		}
	}
}
