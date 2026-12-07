package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/middleware"
)

type projectRoutesFixture struct {
	database *gorm.DB
	router   *gin.Engine
	admin    string
	readonly string
}

func newProjectRoutesFixture(t *testing.T) projectRoutesFixture {
	t.Helper()
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "projects.db"))
	if err != nil {
		t.Fatal(err)
	}
	database.Logger = logger.Default.LogMode(logger.Silent)
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := database.AutoMigrate(&db.User{}, &db.APIToken{}, &db.Project{}, &db.ProjectPackage{}, &db.AuditLog{}, &db.TamperRecord{}); err != nil {
		t.Fatal(err)
	}
	fixture := projectRoutesFixture{database: database}
	for _, role := range []string{"admin", "readonly"} {
		user := db.User{Username: role, PasswordHash: "unused", Role: role, Enabled: true}
		if err := database.Create(&user).Error; err != nil {
			t.Fatal(err)
		}
		token, err := middleware.GenerateJWT(authTestJWTSecret, user, time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		if role == "admin" {
			fixture.admin = token
		} else {
			fixture.readonly = token
		}
	}
	cfg := &config.Config{Auth: config.AuthConfig{JWTSecret: authTestJWTSecret, TokenTTL: time.Hour}}
	fixture.router = gin.New()
	RegisterRoutes(fixture.router, Deps{
		LifecycleContext: context.Background(), DB: database, Config: cfg,
		ConfigStore: config.NewStore(filepath.Join(t.TempDir(), "config.toml"), cfg, zap.NewAtomicLevel()),
		EventBus:    cache.NewEventBus(),
	})
	return fixture
}

func projectRequest(router *gin.Engine, method, path, body, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "/api/v1/admin/projects"+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, req)
	return response
}

func requireProjectResponse(t *testing.T, response *httptest.ResponseRecorder, status int) {
	t.Helper()
	if response.Code != status {
		t.Fatalf("response = %d %s; want %d", response.Code, response.Body.String(), status)
	}
}

func projectTotal(t *testing.T, fixture projectRoutesFixture) int {
	t.Helper()
	response := projectRequest(fixture.router, http.MethodGet, "", "", fixture.admin)
	requireProjectResponse(t, response, http.StatusOK)
	var body struct {
		Total int `json:"total"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body.Total
}

func TestProjectLifecycleAndRoutePermissions(t *testing.T) {
	fixture := newProjectRoutesFixture(t)
	created := projectRequest(fixture.router, http.MethodPost, "", `{"name":"First project"}`, fixture.admin)
	requireProjectResponse(t, created, http.StatusCreated)
	var project struct {
		ID        uint      `json:"id"`
		Token     string    `json:"token"`
		CreatedAt time.Time `json:"created_at"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &project); err != nil {
		t.Fatal(err)
	}
	if project.ID == 0 || !strings.HasPrefix(project.Token, "depsilo_proj_") || project.CreatedAt.IsZero() {
		t.Fatalf("invalid creation response: %s", created.Body.String())
	}
	path := fmt.Sprintf("/%d", project.ID)
	for _, route := range []struct{ method, path, body string }{
		{http.MethodGet, "", ""}, {http.MethodGet, path, ""}, {http.MethodGet, path + "/packages", ""},
		{http.MethodGet, path + "/sbom", ""}, {http.MethodPost, "", `{"name":"Second"}`},
		{http.MethodPut, path, `{"description":"changed"}`}, {http.MethodDelete, path, ""}, {http.MethodPost, path + "/token", ""},
	} {
		requireProjectResponse(t, projectRequest(fixture.router, route.method, route.path, route.body, ""), http.StatusUnauthorized)
		want := http.StatusForbidden
		if route.method == http.MethodGet {
			// Reading a project, including its SBOM, is open to every role.
			want = http.StatusOK
		}
		requireProjectResponse(t, projectRequest(fixture.router, route.method, route.path, route.body, fixture.readonly), want)
	}
	// The number of projects is not limited.
	for i := range 3 {
		requireProjectResponse(t, projectRequest(fixture.router, http.MethodPost, "", fmt.Sprintf(`{"name":"More %d"}`, i), fixture.admin), http.StatusCreated)
	}
	if total := projectTotal(t, fixture); total != 4 {
		t.Fatalf("projects = %d, want 4", total)
	}
	requireProjectResponse(t, projectRequest(fixture.router, http.MethodPut, path, `{"description":"changed"}`, fixture.admin), http.StatusOK)
	requireProjectResponse(t, projectRequest(fixture.router, http.MethodPost, path+"/token", "", fixture.admin), http.StatusOK)
	requireProjectResponse(t, projectRequest(fixture.router, http.MethodGet, path+"/sbom", "", fixture.admin), http.StatusOK)
	requireProjectResponse(t, projectRequest(fixture.router, http.MethodDelete, path, "", fixture.admin), http.StatusOK)
	if total := projectTotal(t, fixture); total != 3 {
		t.Fatalf("projects after delete = %d, want 3", total)
	}
}

func TestProjectFailedWriteReturnsNoToken(t *testing.T) {
	fixture := newProjectRoutesFixture(t)
	if err := fixture.database.Exec(`CREATE TRIGGER reject_project BEFORE INSERT ON projects
		BEGIN SELECT RAISE(ABORT, 'injected write failure'); END`).Error; err != nil {
		t.Fatal(err)
	}
	response := projectRequest(fixture.router, http.MethodPost, "", `{"name":"Rejected"}`, fixture.admin)
	requireProjectResponse(t, response, http.StatusInternalServerError)
	if strings.Contains(response.Body.String(), `"token":`) {
		t.Fatalf("failed write returned a token: %s", response.Body.String())
	}
	if total := projectTotal(t, fixture); total != 0 {
		t.Fatalf("failed write left %d projects", total)
	}
	if err := fixture.database.Exec("DROP TRIGGER reject_project").Error; err != nil {
		t.Fatal(err)
	}
	requireProjectResponse(t, projectRequest(fixture.router, http.MethodPost, "", `{"name":"Accepted"}`, fixture.admin), http.StatusCreated)
}
