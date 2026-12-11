package api

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/bcrypt"

	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/identity"
	"depsilo/internal/middleware"
)

// signInRequestFrom sends a same-origin JSON sign-in request from one client
// address; the routers below trust no proxy, so the address is the client's.
func signInRequestFrom(router http.Handler, address, path, body string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18081"+path, strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Origin", "http://127.0.0.1:18081")
	request.RemoteAddr = net.JoinHostPort(address, "43210")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}

const signInTestPassword = "Tr0ub4dor&Correct"

func newPasswordSignInAPI(t *testing.T) *gin.Engine {
	t.Helper()
	database := newAPIAuthTestDB(t)
	hash, err := bcrypt.GenerateFromPassword([]byte(signInTestPassword), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Create(&db.User{Username: "operator", PasswordHash: string(hash), Role: "admin", Enabled: true}).Error; err != nil {
		t.Fatal(err)
	}
	handler := NewAuthHandler(database, config.AuthConfig{JWTSecret: authTestJWTSecret, TokenTTL: time.Hour})
	router := gin.New()
	_ = router.SetTrustedProxies(nil)
	router.POST("/api/v1/auth/login", handler.Login)
	return router
}

func passwordLogin(router http.Handler, address, username, password string) *httptest.ResponseRecorder {
	return signInRequestFrom(router, address, "/api/v1/auth/login", fmt.Sprintf(`{"username":%q,"password":%q}`, username, password))
}

// Everyone behind one address shares it: a reverse proxy without
// trusted_proxies, NAT, Docker Desktop's port forwarding, or the hosts of an
// IPv6 LAN, which share a /64. A client there that fails sign-in under many
// user names must neither refuse another user's first attempt nor reset the
// count of a name it attacks.
func TestPasswordSignInLimitsBehindOneSharedAddress(t *testing.T) {
	for _, shared := range []struct{ name, attacker, victim string }{
		{"IPv4 address", "127.0.0.1", "127.0.0.1"},
		{"IPv6 /64", "2001:db8:1:2::a1", "2001:db8:1:2::b2"},
	} {
		t.Run("32 user names from one "+shared.name+" refuse no one else", func(t *testing.T) {
			router := newPasswordSignInAPI(t)
			for i := 0; i < 32; i++ {
				passwordLogin(router, shared.attacker, fmt.Sprintf("junk-%d", i), "wrong-password")
			}
			if response := passwordLogin(router, shared.victim, "operator", signInTestPassword); response.Code != http.StatusOK {
				t.Fatalf("administrator's first attempt: %d %s", response.Code, response.Body)
			}
			if response := passwordLogin(router, shared.victim, "someone-else", "wrong-password"); response.Code != http.StatusUnauthorized {
				t.Fatalf("another user's first attempt: %d %s", response.Code, response.Body)
			}
		})
	}

	t.Run("an address is refused only after 160 attempts a minute", func(t *testing.T) {
		router := newPasswordSignInAPI(t)
		for i := 0; i < 159; i++ {
			if response := passwordLogin(router, "203.0.113.5", fmt.Sprintf("junk-%d", i), "wrong-password"); response.Code != http.StatusUnauthorized {
				t.Fatalf("attempt %d: %d %s", i, response.Code, response.Body)
			}
		}
		if response := passwordLogin(router, "203.0.113.5", "operator", signInTestPassword); response.Code != http.StatusOK {
			t.Fatalf("the 160th attempt: %d %s", response.Code, response.Body)
		}
		// The sign-in forgave the operator's attempt; one more failure takes
		// the address to its 160 attempts.
		passwordLogin(router, "203.0.113.5", "junk-last", "wrong-password")
		limited := passwordLogin(router, "203.0.113.5", "operator", signInTestPassword)
		if limited.Code != http.StatusTooManyRequests || limited.Header().Get("Retry-After") == "" {
			t.Fatalf("attempt past the address's budget: %d %s", limited.Code, limited.Body)
		}
		if response := passwordLogin(router, "203.0.113.6", "operator", signInTestPassword); response.Code != http.StatusOK {
			t.Fatalf("another address: %d %s", response.Code, response.Body)
		}
	})

	t.Run("other user names do not reset the count of a name", func(t *testing.T) {
		router := newPasswordSignInAPI(t)
		for attempt := 0; attempt < 4; attempt++ {
			passwordLogin(router, "198.51.100.40", "operator", "wrong-password")
		}
		for i := 0; i < 100; i++ {
			passwordLogin(router, "198.51.100.40", fmt.Sprintf("junk-%d", i), "wrong-password")
		}
		if response := passwordLogin(router, "198.51.100.40", "operator", "wrong-password"); response.Code != http.StatusUnauthorized {
			t.Fatalf("fifth attempt: %d %s", response.Code, response.Body)
		}
		if response := passwordLogin(router, "198.51.100.40", "operator", signInTestPassword); response.Code != http.StatusTooManyRequests {
			t.Fatalf("sixth attempt for one name in a minute: %d %s", response.Code, response.Body)
		}
	})

	t.Run("changing address within a /64 does not add attempts", func(t *testing.T) {
		router := newPasswordSignInAPI(t)
		guesses := 0
		// Four guesses from each address leave none of them blocked.
		for host := 1; host <= 100; host++ {
			for attempt := 0; attempt < 4; attempt++ {
				if passwordLogin(router, fmt.Sprintf("2001:db8:9:9::%x", host), "operator", "wrong-password").Code == http.StatusUnauthorized {
					guesses++
				}
			}
		}
		if guesses > 160 {
			t.Fatalf("one /64 made %d guesses, want at most 160", guesses)
		}
		if response := passwordLogin(router, "2001:db8:9:a::1", "operator", signInTestPassword); response.Code != http.StatusOK {
			t.Fatalf("a client in another /64: %d %s", response.Code, response.Body)
		}
	})
}

// newSSOSignInAPI serves an enabled OIDC source and an LDAP source whose
// directory is unreachable, so a directory login that the limits let through
// answers 503 LDAP_UNAVAILABLE.
func newSSOSignInAPI(t *testing.T) (*gin.Engine, string) {
	t.Helper()
	router, database, auth, token, h := newOIDCAPI(t, true)
	auth.Sources["directory"] = config.AuthenticationSourceConfig{
		Protocol: "ldap", OIDCConfig: config.OIDCConfig{Enabled: true, DisplayName: "Company directory", AdminGroups: []string{"cn=admins,ou=groups,dc=example,dc=test"}, SessionTTL: 30 * time.Minute},
		LDAP: &config.LDAPConfig{URL: "ldaps://127.0.0.1:1", BindDN: "cn=service,dc=example,dc=test", BindPassword: "private-bind-secret", UserBaseDN: "ou=users,dc=example,dc=test", UserFilter: "(uid={username})", SubjectAttribute: "entryUUID", DisplayNameAttribute: "cn", GroupsAttribute: "memberOf"},
	}
	var err error
	if h.registry, err = identity.NewRegistry(database, auth); err != nil {
		t.Fatal(err)
	}
	router.POST("/api/v1/auth/ldap/login", h.LDAPLogin)
	router.POST("/api/v1/auth/identities/ldap/link", middleware.JWTOnly(auth.JWTSecret, database), h.LDAPLink)
	return router, token
}

func ssoStart(router http.Handler, address string) *httptest.ResponseRecorder {
	return signInRequestFrom(router, address, "/api/v1/auth/oidc/start", `{"provider_id":"example","return_to":"/admin"}`)
}

func directoryLogin(router http.Handler, address, provider, username string) *httptest.ResponseRecorder {
	return signInRequestFrom(router, address, "/api/v1/auth/ldap/login", fmt.Sprintf(`{"provider_id":%q,"username":%q,"password":"wrong-password","return_to":"/admin"}`, provider, username))
}

func expectDirectoryReached(t *testing.T, response *httptest.ResponseRecorder, who string) {
	t.Helper()
	if response.Code != http.StatusServiceUnavailable || !strings.Contains(response.Body.String(), "LDAP_UNAVAILABLE") {
		t.Fatalf("%s did not reach the directory: %d %s", who, response.Code, response.Body)
	}
}

// OIDC and LDAP sign-in count each client by its own address, so no client
// spends a budget that other clients need; the budget of one account across
// addresses still holds.
func TestSSOSignInLimitsKeepOtherClientsAbleToSignIn(t *testing.T) {
	t.Run("40 clients start sign-in within a minute", func(t *testing.T) {
		router, _ := newSSOSignInAPI(t)
		for i := 1; i <= 40; i++ {
			if response := ssoStart(router, fmt.Sprintf("192.0.2.%d", i)); response.Code != http.StatusOK {
				t.Fatalf("client %d: %d %s", i, response.Code, response.Body)
			}
		}
	})

	t.Run("40 directory users sign in within a minute", func(t *testing.T) {
		router, _ := newSSOSignInAPI(t)
		for i := 1; i <= 40; i++ {
			expectDirectoryReached(t, directoryLogin(router, fmt.Sprintf("192.0.2.%d", i), "directory", fmt.Sprintf("user-%d", i)), fmt.Sprintf("user %d", i))
		}
	})

	for _, attackers := range []struct {
		name    string
		address func(int) string
	}{
		{"seven IPv4 hosts", func(i int) string { return fmt.Sprintf("203.0.113.%d", i+1) }},
		{"seven addresses of one IPv6 /64", func(i int) string { return fmt.Sprintf("2001:db8:5:6::%x", i+1) }},
	} {
		t.Run("junk directory logins from "+attackers.name+" refuse no one else", func(t *testing.T) {
			router, _ := newSSOSignInAPI(t)
			for i := 0; i < 7; i++ {
				for j := 0; j < 5; j++ {
					directoryLogin(router, attackers.address(i), "nonexistent", fmt.Sprintf("junk-%d-%d", i, j))
				}
			}
			// A client elsewhere, and a host on the same IPv6 LAN.
			for _, victim := range []string{"198.51.100.7", "2001:db8:5:6::99"} {
				if response := ssoStart(router, victim); response.Code != http.StatusOK {
					t.Fatalf("OIDC start from %s: %d %s", victim, response.Code, response.Body)
				}
				expectDirectoryReached(t, directoryLogin(router, victim, "directory", "alice"), "alice from "+victim)
			}
		})
	}

	t.Run("account choice guesses from seven hosts refuse no one else", func(t *testing.T) {
		router, _ := newSSOSignInAPI(t)
		for i := 1; i <= 7; i++ {
			for j := 0; j < 5; j++ {
				signInRequestFrom(router, fmt.Sprintf("203.0.113.%d", i), "/api/v1/auth/identity/resolve", fmt.Sprintf(`{"action":"link","username":"junk-%d-%d","password":"wrong-password"}`, i, j))
			}
		}
		if response := ssoStart(router, "198.51.100.8"); response.Code != http.StatusOK {
			t.Fatalf("OIDC start: %d %s", response.Code, response.Body)
		}
	})

	t.Run("the hosts of an IPv6 LAN each keep their own budget", func(t *testing.T) {
		router, _ := newSSOSignInAPI(t)
		for i := 1; i <= 40; i++ {
			if response := ssoStart(router, fmt.Sprintf("2001:db8:7:8::%x", i)); response.Code != http.StatusOK {
				t.Fatalf("host %d: %d %s", i, response.Code, response.Body)
			}
		}
	})

	t.Run("changing address within a /64 does not add sign-in requests", func(t *testing.T) {
		router, _ := newSSOSignInAPI(t)
		started := 0
		for i := 1; i <= 200; i++ {
			if ssoStart(router, fmt.Sprintf("2001:db8:7:9::%x", i)).Code == http.StatusOK {
				started++
			}
		}
		if started != 160 {
			t.Fatalf("one /64 started %d sign-ins, want 160", started)
		}
		if response := ssoStart(router, "2001:db8:7:a::1"); response.Code != http.StatusOK {
			t.Fatalf("a client in another /64: %d %s", response.Code, response.Body)
		}
	})

	t.Run("one account's guesses stay limited across addresses", func(t *testing.T) {
		router, token := newSSOSignInAPI(t)
		for i := 1; i <= 5; i++ {
			expectDirectoryReached(t, directoryLogin(router, fmt.Sprintf("192.0.2.%d", i), "directory", "alice"), fmt.Sprintf("attempt %d", i))
		}
		if response := directoryLogin(router, "192.0.2.6", "directory", "Alice"); response.Code != http.StatusTooManyRequests || response.Header().Get("Retry-After") == "" {
			t.Fatalf("sixth guess for one account: %d %s", response.Code, response.Body)
		}
		// Binding the account from a signed-in local user spends the same budget.
		request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18081/api/v1/auth/identities/ldap/link", strings.NewReader(`{"provider_id":"directory","password":"correct-password","username":"alice","directory_password":"wrong-password"}`))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Origin", "http://127.0.0.1:18081")
		request.Header.Set("Authorization", "Bearer "+token)
		request.RemoteAddr = "192.0.2.7:43210"
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		if response.Code != http.StatusTooManyRequests {
			t.Fatalf("binding guess for a limited account: %d %s", response.Code, response.Body)
		}
	})

	t.Run("junk sign-ins refuse no administrator's check of a source", func(t *testing.T) {
		router, token, _ := newLDAPAPI(t)
		for i := 1; i <= 7; i++ {
			for j := 0; j < 5; j++ {
				directoryLogin(router, fmt.Sprintf("203.0.113.%d", i), "nonexistent", fmt.Sprintf("junk-%d-%d", i, j))
			}
		}
		request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18081/api/v1/admin/authentication/ldap/check", strings.NewReader(`{"id":"directory","protocol":"ldap","create":false,"settings":{}}`))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Origin", "http://127.0.0.1:18081")
		request.Header.Set("Authorization", "Bearer "+token)
		request.RemoteAddr = "192.0.2.50:43210"
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		expectDirectoryReached(t, response, "the administrator's check")
	})
}
