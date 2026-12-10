package server

import "depsilo/internal/egress"

// feedProxy returns the proxy of one of Depsilo's own data feeds, the OSV
// scanner or the blocklist sync, fetching from target: the feed's own proxy
// setting, otherwise [egress] upstream_proxy unless target names a loopback
// host or one that no_proxy lists. One outbound proxy, such as the one setup
// asks for, then carries every request Depsilo itself sends out.
func feedProxy(own, target string, policy egress.Policy) string {
	if own != "" {
		return own
	}
	return policy.UpstreamProxyFor(target)
}
