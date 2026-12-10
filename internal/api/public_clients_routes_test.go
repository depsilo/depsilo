package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/api/contract"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/exposure"
	"depsilo/internal/middleware"
)

// publicClientsTestServer is one run of the service over a database that
// outlives it, so a test can restart the service.
type publicClientsTestServer struct {
	router   *gin.Engine
	adminJWT string
	readonly string
}

func newPublicClientsDatabase(t *testing.T) (*gorm.DB, db.User) {
	t.Helper()
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "public-clients.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if sqlDatabase, err := database.DB(); err == nil {
			_ = sqlDatabase.Close()
		}
	})
	user := db.User{Username: "operator", PasswordHash: "unused", Role: "admin", Enabled: true}
	if err := database.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256([]byte("read-only-api-token"))
	if err := database.Create(&db.APIToken{UserID: user.ID, Name: "reader", TokenHash: hex.EncodeToString(digest[:]), Permissions: "readonly"}).Error; err != nil {
		t.Fatal(err)
	}
	return database, user
}

// startPublicClientsServer wires the monitor the way the server does: its
// middleware runs before every route.
func startPublicClientsServer(t *testing.T, database *gorm.DB, user db.User) publicClientsTestServer {
	t.Helper()
	gin.SetMode(gin.TestMode)
	jwtToken, err := middleware.GenerateJWT(authTestJWTSecret, user, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	monitor := exposure.NewMonitor(database)
	cfg := &config.Config{Auth: config.AuthConfig{JWTSecret: authTestJWTSecret, TokenTTL: time.Hour}}
	router := gin.New()
	router.Use(monitor.Middleware())
	RegisterRoutes(router, Deps{
		LifecycleContext: context.Background(),
		DB:               database,
		Config:           cfg,
		ConfigStore:      config.NewStore(filepath.Join(t.TempDir(), "config.toml"), cfg, zap.NewAtomicLevel()),
		EventBus:         cache.NewEventBus(),
		PublicClients:    monitor,
	})
	return publicClientsTestServer{router: router, adminJWT: jwtToken, readonly: "read-only-api-token"}
}

func (s publicClientsTestServer) do(t *testing.T, method, path, client, token string, body any) int {
	t.Helper()
	request := httptest.NewRequest(method, path, nil)
	request.RemoteAddr = client + ":40000"
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	s.router.ServeHTTP(response, request)
	if body != nil && response.Code == http.StatusOK {
		if err := json.Unmarshal(response.Body.Bytes(), body); err != nil {
			t.Fatalf("%s %s: decode %s: %v", method, path, response.Body, err)
		}
	}
	return response.Code
}

func (s publicClientsTestServer) publicClients(t *testing.T) contract.PublicClients {
	t.Helper()
	var body contract.PublicClients
	if status := s.do(t, http.MethodGet, "/api/v1/admin/public-clients", "192.168.1.5", s.readonly, &body); status != http.StatusOK {
		t.Fatalf("GET public-clients answered %d", status)
	}
	return body
}

func auditEntries(t *testing.T, server publicClientsTestServer, action string) []contract.AuditLog {
	t.Helper()
	var page contract.AuditLogListResponse
	if status := server.do(t, http.MethodGet, "/api/v1/admin/audit-logs?package=public_clients", "192.168.1.5", server.adminJWT, &page); status != http.StatusOK {
		t.Fatalf("GET audit-logs answered %d", status)
	}
	var entries []contract.AuditLog
	for _, item := range page.Items {
		if item.Action == action {
			entries = append(entries, item)
		}
	}
	return entries
}

func TestPublicClientAcknowledgementIsDurableAndAudited(t *testing.T) {
	database, user := newPublicClientsDatabase(t)
	server := startPublicClientsServer(t, database, user)

	// An anonymous client from a public network reads the service description.
	if status := server.do(t, http.MethodGet, "/api/v1/discover", "203.0.113.10", "", nil); status != http.StatusOK {
		t.Fatalf("GET discover answered %d", status)
	}
	var dashboard contract.DashboardResponse
	if status := server.do(t, http.MethodGet, "/api/v1/admin/dashboard", "192.168.1.5", server.adminJWT, &dashboard); status != http.StatusOK {
		t.Fatalf("GET dashboard answered %d", status)
	}
	networks := dashboard.PublicClients.Networks
	if len(networks) != 1 || networks[0].Network != "203.0.113.0/24" || networks[0].Requests != 1 ||
		len(networks[0].Routes) != 1 || networks[0].Routes[0] != contract.PublicClientRouteAPI {
		t.Fatalf("dashboard public clients = %+v, want one API request from 203.0.113.0/24", dashboard.PublicClients)
	}
	if dashboard.PublicClients.Acknowledgement != nil || dashboard.PublicClients.Other != nil {
		t.Fatalf("dashboard public clients = %+v, want no acknowledgement and no overflow", dashboard.PublicClients)
	}

	if status := server.do(t, http.MethodPost, "/api/v1/admin/public-clients/acknowledgement", "192.168.1.5", server.readonly, nil); status != http.StatusForbidden {
		t.Fatalf("a read-only token acknowledged: %d", status)
	}
	before := time.Now().UTC().Add(-time.Second)
	var acknowledged contract.PublicClients
	if status := server.do(t, http.MethodPost, "/api/v1/admin/public-clients/acknowledgement", "192.168.1.5", server.adminJWT, &acknowledged); status != http.StatusOK {
		t.Fatalf("POST acknowledgement answered %d", status)
	}
	ack := acknowledged.Acknowledgement
	if ack == nil || ack.By != "operator" || ack.At.Before(before) || len(acknowledged.Networks) != 1 {
		t.Fatalf("acknowledgement response = %+v, want the operator now and the record kept", acknowledged)
	}
	entries := auditEntries(t, server, "public_clients_acknowledge")
	if len(entries) != 1 || entries[0].Ecosystem != "admin" || entries[0].CacheResult != "success" ||
		entries[0].UserAgent != "operator:1" || entries[0].Version != "operator" || entries[0].ClientIP != "192.168.1.5" {
		t.Fatalf("acknowledgement audit = %+v, want one successful entry for operator 1 from 192.168.1.5", entries)
	}

	// A restart starts an empty record and keeps the acknowledgement.
	server = startPublicClientsServer(t, database, user)
	restarted := server.publicClients(t)
	if len(restarted.Networks) != 0 || restarted.Acknowledgement == nil ||
		restarted.Acknowledgement.By != "operator" || !restarted.Acknowledgement.At.Equal(ack.At) {
		t.Fatalf("after a restart = %+v, want no networks and the acknowledgement of %s", restarted, ack.At)
	}

	if status := server.do(t, http.MethodDelete, "/api/v1/admin/public-clients/acknowledgement", "192.168.1.5", server.readonly, nil); status != http.StatusForbidden {
		t.Fatalf("a read-only token withdrew: %d", status)
	}
	var withdrawn contract.PublicClients
	if status := server.do(t, http.MethodDelete, "/api/v1/admin/public-clients/acknowledgement", "192.168.1.5", server.adminJWT, &withdrawn); status != http.StatusOK || withdrawn.Acknowledgement != nil {
		t.Fatalf("DELETE acknowledgement = %d %+v, want it withdrawn", status, withdrawn)
	}
	// Withdrawing again changes nothing and records nothing.
	if status := server.do(t, http.MethodDelete, "/api/v1/admin/public-clients/acknowledgement", "192.168.1.5", server.adminJWT, nil); status != http.StatusOK {
		t.Fatalf("a second DELETE answered %d", status)
	}
	if entries := auditEntries(t, server, "public_clients_withdraw"); len(entries) != 1 || entries[0].UserAgent != "operator:1" {
		t.Fatalf("withdrawal audit = %+v, want one entry for operator 1", entries)
	}
	if after := startPublicClientsServer(t, database, user).publicClients(t); after.Acknowledgement != nil {
		t.Fatalf("after a restart the withdrawn acknowledgement is back: %+v", after.Acknowledgement)
	}
}
