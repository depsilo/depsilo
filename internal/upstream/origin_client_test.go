package upstream

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"depsilo/internal/egress"
)

func TestNewOriginClientUsesTheUpstreamTransport(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "ok")
	}))
	defer server.Close()

	direct, err := NewOriginClient(server.URL+"/osv", "", egress.Policy{})
	if err != nil {
		t.Fatal(err)
	}
	if direct.Timeout != 0 {
		t.Fatalf("client timeout = %s, want none: callers bound their own requests", direct.Timeout)
	}
	transport := direct.Transport.(*http.Transport)
	if transport.DialContext == nil || transport.Proxy != nil || transport.ResponseHeaderTimeout == 0 {
		t.Fatalf("direct transport = %+v, want the guarded dialer and a header timeout", transport)
	}
	response, err := direct.Get(server.URL + "/osv/npm/modified_id.csv")
	if err != nil {
		t.Fatalf("a loopback origin reaches itself: %v", err)
	}
	_ = response.Body.Close()

	proxied, err := NewOriginClient("https://osv-vulnerabilities.storage.googleapis.com", "http://127.0.0.1:7890", egress.Policy{})
	if err != nil {
		t.Fatal(err)
	}
	if transport := proxied.Transport.(*http.Transport); transport.Proxy == nil || transport.OnProxyConnectResponse == nil {
		t.Fatalf("proxied transport = %+v, want the proxy and CONNECT classification", transport)
	}

	if _, err := NewOriginClient("https://mirror.example/osv?token=x", "", egress.Policy{}); err == nil || strings.Contains(err.Error(), "token=x") {
		t.Fatalf("an origin with a query = %v, want a refusal without the query", err)
	}
}
