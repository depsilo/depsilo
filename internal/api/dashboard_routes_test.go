package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/middleware"
)

// router.go hands isolated mode to the dashboard, so the Overview can name
// the mode: GET /admin/dashboard always carries offline, true exactly when
// [offline] is enabled.
func TestDashboardReportsIsolatedMode(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, isolated := range []bool{false, true} {
		database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "dashboard.db"))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if sqlDatabase, err := database.DB(); err == nil {
				_ = sqlDatabase.Close()
			}
		})
		if err := db.AutoMigrate(database); err != nil {
			t.Fatal(err)
		}
		user := db.User{Username: "operator", PasswordHash: "unused", Role: "admin", Enabled: true}
		if err := database.Create(&user).Error; err != nil {
			t.Fatal(err)
		}
		token, err := middleware.GenerateJWT(authTestJWTSecret, user, time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		cfg := &config.Config{Auth: config.AuthConfig{JWTSecret: authTestJWTSecret, TokenTTL: time.Hour}}
		cfg.Offline.Enabled = isolated
		router := gin.New()
		RegisterRoutes(router, Deps{
			LifecycleContext: context.Background(),
			DB:               database,
			Config:           cfg,
			ConfigStore:      config.NewStore(filepath.Join(t.TempDir(), "config.toml"), cfg, zap.NewAtomicLevel()),
			EventBus:         cache.NewEventBus(),
		})

		request := httptest.NewRequest(http.MethodGet, "/api/v1/admin/dashboard", nil)
		request.Header.Set("Authorization", "Bearer "+token)
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		var body map[string]json.RawMessage
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil {
			t.Fatalf("isolated = %t: GET dashboard = %d %.300s", isolated, response.Code, response.Body.String())
		}
		if got := string(body["offline"]); got != strconv.FormatBool(isolated) {
			t.Errorf("isolated = %t: dashboard offline = %q, want %t", isolated, got, isolated)
		}
	}
}
