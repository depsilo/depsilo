package server

import (
	"testing"

	"depsilo/internal/blocklist"
	"depsilo/internal/egress"
)

func TestFeedProxyFallsBackToTheUpstreamProxy(t *testing.T) {
	policy, err := egress.NewPolicy("http://proxy.lan:7890", []string{"osv.lan"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	direct, err := egress.NewPolicy("", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, testCase := range []struct {
		name, own, target string
		policy            egress.Policy
		want              string
	}{
		{"the blocklist mirror uses upstream_proxy", "", blocklist.DefaultMirrorURL, policy, "http://proxy.lan:7890"},
		{"the OSV API uses upstream_proxy", "", "https://api.osv.dev", policy, "http://proxy.lan:7890"},
		{"a feed's own proxy wins", "http://feed.lan:3128", "https://api.osv.dev", policy, "http://feed.lan:3128"},
		{"no_proxy keeps a feed direct", "", "https://osv.lan/v1", policy, ""},
		{"a loopback feed stays direct", "", "http://127.0.0.1:8080", policy, ""},
		{"without upstream_proxy a feed is direct", "", "https://api.osv.dev", direct, ""},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			if got := feedProxy(testCase.own, testCase.target, testCase.policy); got != testCase.want {
				t.Fatalf("feedProxy(%q, %q) = %q, want %q", testCase.own, testCase.target, got, testCase.want)
			}
		})
	}
}
