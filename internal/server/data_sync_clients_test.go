package server

import (
	"testing"

	"depsilo/internal/blocklist"
	"depsilo/internal/egress"
)

// One outbound proxy, such as the one setup asks for, carries every request
// Depsilo itself sends out: [egress] upstream_proxy also carries the blocklist
// mirror and the OSV API unless their own key sets a proxy or no_proxy or a
// loopback host keeps them direct. None of these answers consults the
// environment; egress.TestSyncProxyForPrecedence covers the environment step
// that applies when upstream_proxy is unset.
func TestDataSyncClientsFollowTheUpstreamProxy(t *testing.T) {
	policy, err := egress.NewPolicy("http://proxy.lan:7890", []string{"osv.lan"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, testCase := range []struct {
		name, own, origin string
		wantSource        egress.ProxySource
		wantProxy         string
	}{
		{"the blocklist mirror uses upstream_proxy", "", blocklist.DefaultMirrorURL, egress.ProxySourceEgress, "http://proxy.lan:7890"},
		{"the OSV API uses upstream_proxy", "", "https://api.osv.dev", egress.ProxySourceEgress, "http://proxy.lan:7890"},
		{"a client's own proxy wins", "http://feed.lan:3128", "https://api.osv.dev", egress.ProxySourceOwn, "http://feed.lan:3128"},
		{"the reported proxy carries no credentials", "http://user:secret@feed.lan:3128", "https://api.osv.dev", egress.ProxySourceOwn, "http://feed.lan:3128"},
		{"no_proxy keeps a client direct", "", "https://osv.lan/v1", egress.ProxySourceDirect, ""},
		{"a loopback source stays direct", "", "http://127.0.0.1:8080", egress.ProxySourceDirect, ""},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			got, err := newDataSyncClient("test client", testCase.origin, testCase.own, policy)
			if err != nil {
				t.Fatal(err)
			}
			if got.client == nil || got.proxySource != testCase.wantSource || got.proxyOrigin != testCase.wantProxy {
				t.Fatalf("newDataSyncClient(%q, own %q) = proxy %q from %q, want %q from %q",
					testCase.origin, testCase.own, got.proxyOrigin, got.proxySource, testCase.wantProxy, testCase.wantSource)
			}
		})
	}
}
