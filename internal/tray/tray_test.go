package tray

import (
	"encoding/json"
	"testing"
)

// The tray's doctor line and status glyph read the public stats as "depsilo
// doctor" does: an Upstream nothing has measured is not counted as healthy,
// and an isolated instance, which contacts no Upstream, reports its mode
// instead of an Upstream count.
func TestTrayStatsSummarizeUpstreams(t *testing.T) {
	for _, test := range []struct {
		name    string
		body    string
		summary string
		anyDown bool
	}{
		{
			name:    "measured and new upstreams",
			body:    `{"service":{"offline":false},"upstreams":[{"healthy":true,"has_observations":true},{"healthy":true,"has_observations":false},{"healthy":false,"has_observations":true}]}`,
			summary: "1/3 upstreams healthy, 1 not checked yet",
			anyDown: true,
		},
		{
			name:    "all measured",
			body:    `{"service":{},"upstreams":[{"healthy":true,"has_observations":true}]}`,
			summary: "1/1 upstreams healthy",
		},
		{
			name:    "isolated",
			body:    `{"service":{"offline":true},"upstreams":[{"healthy":true,"has_observations":false},{"healthy":false,"has_observations":false}]}`,
			summary: "isolated mode: Upstreams are not contacted",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			var stats trayStats
			if err := json.Unmarshal([]byte(test.body), &stats); err != nil {
				t.Fatal(err)
			}
			if got := stats.upstreamSummary(); got != test.summary {
				t.Errorf("summary = %q, want %q", got, test.summary)
			}
			if got := stats.anyUpstreamDown(); got != test.anyDown {
				t.Errorf("anyUpstreamDown = %t, want %t", got, test.anyDown)
			}
		})
	}
}
