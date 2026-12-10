package upstream

import (
	"net/http"

	"depsilo/internal/egress"
)

// NewOriginClient builds the client of a data source that is not a package
// Upstream, such as the known-malicious blocklist mirror or the OSV API, with
// the Upstream transport: through proxy when one is set, and otherwise
// through the guarded dialer that applies policy (allow_fake_ip and
// private_ranges). A proxy that refuses CONNECT is classified as
// FailureEgressProxy. Dial, TLS and response-header timeouts apply, and the
// client has no total timeout: callers bound requests themselves.
func NewOriginClient(origin, proxy string, policy egress.Policy) (*http.Client, error) {
	return buildClient(proxy, origin, PoolOptions{Egress: policy})
}
