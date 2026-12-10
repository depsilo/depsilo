package upstream

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"depsilo/internal/egress"
	"depsilo/internal/traffic"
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

// The blocklist sync and the OSV scanner are not package traffic: the sync
// counts its own bytes for Admin's blocklist view, so their clients never
// reach the upstream traffic meter, a request's attribution or the
// background figures, which would count those bytes twice and lower the
// Overview's saving.
func TestNewOriginClientStaysOutOfPackageTraffic(t *testing.T) {
	meter := traffic.NewMeter()
	SetTrafficMeter(meter)
	t.Cleanup(func() { SetTrafficMeter(nil) })
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "2026-12-10T00:00:00Z,MAL-2026-0001\n")
	}))
	defer server.Close()
	client, err := NewOriginClient(server.URL, "", egress.Policy{})
	if err != nil {
		t.Fatal(err)
	}
	background := traffic.NewBackgroundAttribution()
	request, err := http.NewRequestWithContext(traffic.WithAttribution(context.Background(), background),
		http.MethodGet, server.URL+"/npm/modified_id.csv", nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	if n, err := io.Copy(io.Discard, response.Body); n == 0 || err != nil {
		t.Fatalf("read the feed: %d bytes, %v", n, err)
	}
	_ = response.Body.Close()
	if got := meter.Totals(); got != (traffic.Totals{}) {
		t.Fatalf("a data-sync download reached the upstream traffic totals: %+v", got)
	}
	if rate := meter.Snapshot(60, time.Now()); rate.OriginRequests != 0 || rate.OriginBytes != 0 {
		t.Fatalf("a data-sync download reached the origin rate: %+v", rate)
	}
	if requests, bytes := background.Seal(); requests != 0 || bytes != 0 {
		t.Fatalf("a data-sync download counted as background traffic: %d exchanges, %d bytes", requests, bytes)
	}
}
