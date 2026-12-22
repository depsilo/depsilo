package server

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"go.uber.org/zap"

	"depsilo/internal/servetls"
)

// Certificate files in the state directory are all it takes: the service
// answers HTTPS on its ordinary port, writes https:// addresses into what it
// serves there, and keeps answering plain HTTP with http:// addresses.
func TestStartServerServesHTTPSFromTheStateDirectory(t *testing.T) {
	directory := t.TempDir()
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := probe.Addr().String()
	_ = probe.Close()
	_, port, _ := net.SplitHostPort(address)
	document := fmt.Sprintf(`config_version = 1
[server]
host = "127.0.0.1"
port = %s
log_level = "error"
[access_log]
rollup_enabled = false
backfill_on_start = false
[upstream_updates]
enabled = false
[security]
enabled = false
[supply_chain.blocklist]
enabled = false
[auth]
jwt_secret = "https-test-signing-secret-with-sufficient-length"
`, port)
	configPath := filepath.Join(directory, "config.toml")
	if err := os.WriteFile(configPath, []byte(document), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{
		"DEPSILO_DATABASE_DSN", "DEPSILO_DATABASE_DRIVER", "DEPSILO_STORAGE_PATH", "DEPSILO_SERVER_HOST", "DEPSILO_SERVER_PORT",
		"DEPSILO_SERVER_TLS_CERT_FILE", "DEPSILO_SERVER_TLS_KEY_FILE", "DEPSILO_AUTH_JWT_SECRET",
	} {
		t.Setenv(key, "")
	}
	t.Setenv("DEPSILO_CONFIG", configPath)
	t.Setenv("DEPSILO_ADMIN_USERNAME", "operator")
	t.Setenv("DEPSILO_ADMIN_PASSWORD", "Https-test-password-012345")

	key, err := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1), DNSNames: []string{"depsilo.example"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(90 * 24 * time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(directory, "tls"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, block := range map[string]*pem.Block{
		"fullchain.pem": {Type: "CERTIFICATE", Bytes: der},
		"privkey.pem":   {Type: "PRIVATE KEY", Bytes: keyDER},
	} {
		if err := os.WriteFile(filepath.Join(directory, "tls", name), pem.EncodeToMemory(block), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	server, err := StartServer(context.Background(), zap.NewAtomicLevel())
	if err != nil {
		t.Fatalf("StartServer: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := Shutdown(ctx, server); err != nil {
			t.Errorf("shutdown server: %v", err)
		}
	})

	certificate, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(certificate)
	transport := &http.Transport{
		TLSClientConfig: &tls.Config{RootCAs: roots},
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, address)
		},
	}
	t.Cleanup(transport.CloseIdleConnections)
	client := &http.Client{Transport: transport, Timeout: 10 * time.Second}
	call := func(method, url, token string, body, answer any) {
		t.Helper()
		encoded, _ := json.Marshal(body)
		request, err := http.NewRequest(method, url, bytes.NewReader(encoded))
		if err != nil {
			t.Fatal(err)
		}
		request.Header.Set("Content-Type", "application/json")
		if token != "" {
			request.Header.Set("Authorization", "Bearer "+token)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		if response.StatusCode != http.StatusOK {
			t.Fatalf("%s %s = %d", method, url, response.StatusCode)
		}
		if err := json.NewDecoder(response.Body).Decode(answer); err != nil {
			t.Fatal(err)
		}
	}

	for _, origin := range []string{"http://depsilo.example:" + port, "https://depsilo.example:" + port} {
		var discover struct {
			AgentSetup struct {
				PortalURL string `json:"portal_url"`
			} `json:"agent_setup"`
		}
		call(http.MethodGet, origin+"/api/v1/discover", "", nil, &discover)
		if got := discover.AgentSetup.PortalURL; got != origin+"/" {
			t.Errorf("portal_url at %s = %q", origin, got)
		}
	}

	var login struct {
		Token string `json:"token"`
	}
	origin := "https://depsilo.example:" + port
	call(http.MethodPost, origin+"/api/v1/auth/login", "", map[string]string{"username": "operator", "password": "Https-test-password-012345"}, &login)
	var dashboard struct {
		HTTPS struct {
			Active   bool      `json:"active"`
			Names    []string  `json:"names"`
			NotAfter time.Time `json:"not_after"`
			Problem  *string   `json:"problem"`
		} `json:"https"`
	}
	call(http.MethodGet, origin+"/api/v1/admin/dashboard", login.Token, nil, &dashboard)
	if https := dashboard.HTTPS; !https.Active || strings.Join(https.Names, ",") != "depsilo.example" ||
		!https.NotAfter.Equal(certificate.NotAfter) || https.Problem != nil {
		t.Errorf("dashboard https = %+v", https)
	}
}

func TestHTTPSStartupLine(t *testing.T) {
	ends := time.Date(2027, 3, 1, 0, 0, 0, 0, time.UTC)
	for _, tt := range []struct {
		status servetls.Status
		want   string
	}{
		{want: ""},
		{
			status: servetls.Status{Active: true, Names: []string{"a.example", "b.example"}, NotAfter: ends},
			want:   "HTTPS on the same port for a.example, b.example, until 2027-03-01",
		},
		{
			status: servetls.Status{Active: true, NotAfter: ends, Problem: servetls.ProblemExpired},
			want:   "HTTPS on the same port, but the certificate is not valid now (it ends 2027-03-01)",
		},
		{
			status: servetls.Status{Problem: servetls.ProblemUnusable, Detail: "open privkey.pem: permission denied"},
			want:   "HTTPS is off: the certificate files cannot be used: open privkey.pem: permission denied",
		},
	} {
		if got := httpsStartupLine(tt.status); got != tt.want {
			t.Errorf("httpsStartupLine(%+v) = %q, want %q", tt.status, got, tt.want)
		}
	}
}
