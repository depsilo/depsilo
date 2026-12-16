// Package exposure notices clients that reach this instance from public
// networks.
//
// Package routes and the public pages (Quick Start and Status) answer without
// sign-in by design, so an instance that the internet can reach is an open
// mirror: anyone can download through it at the operator's bandwidth cost and
// read the public pages. A Monitor records the public networks requests come
// from, in memory and bounded, logs the first one once per process, and keeps
// the administrator's acknowledgement that the exposure is intended. It never
// refuses a request.
package exposure

import (
	"net/netip"
	"strings"

	"depsilo/internal/egress"
)

// Public reports whether a client address belongs to a public network: a
// global unicast address that is not private (RFC 1918, fc00::/7), loopback,
// link-local or in 100.64.0.0/10 (carrier-grade NAT, and overlay networks
// such as Tailscale), and that lies on none of the attached networks, the
// networks this machine's own interfaces are attached to. An IPv4-mapped
// IPv6 address is judged as the IPv4 address it carries.
func Public(address netip.Addr, attached []netip.Prefix) bool {
	address = address.Unmap().WithZone("")
	if !address.IsGlobalUnicast() || address.IsPrivate() || address.IsLoopback() ||
		address.IsLinkLocalUnicast() || egress.SharedAddressSpace.Contains(address) {
		return false
	}
	for _, network := range attached {
		if network.Contains(address) {
			return false
		}
	}
	return true
}

// networkOf is the network a public address is recorded under: its /24 for
// IPv4 and its /48 for IPv6, never the address itself.
func networkOf(address netip.Addr) netip.Prefix {
	bits := 48
	if address.Is4() {
		bits = 24
	}
	network, _ := address.Prefix(bits)
	return network
}

// Route is the kind of route a request asked for. The values are bits, so a
// set of kinds fits in one Route.
type Route uint8

const (
	// RoutePackage is a package route: an ecosystem, a project path, the
	// Docker registry, an extra index, the compiler caches or the cascade
	// relay.
	RoutePackage Route = 1 << iota
	// RoutePortal is the web app outside /admin (Quick Start, Status) and
	// its files; "portal" stays its wire name.
	RoutePortal
	// RouteAPI is an API route outside Admin, the MCP endpoint and metrics.
	RouteAPI
	// RouteAdmin is Admin: its pages, its API and sign-in.
	RouteAdmin
)

// routeNames lists each kind in the order a set of them is reported.
var routeNames = []struct {
	route Route
	name  string
}{
	{RoutePackage, "package"},
	{RoutePortal, "portal"},
	{RouteAPI, "api"},
	{RouteAdmin, "admin"},
}

// Names returns the name of each kind in the set, in a fixed order.
func (r Route) Names() []string {
	names := make([]string, 0, len(routeNames))
	for _, kind := range routeNames {
		if r&kind.route != 0 {
			names = append(names, kind.name)
		}
	}
	return names
}

// String joins the names of the kinds in the set with commas.
func (r Route) String() string {
	return strings.Join(r.Names(), ",")
}

// routeOf names the kind of route a request path belongs to. matched says
// whether a registered route answers the path; every other path falls through
// to the browser application. The liveness and readiness probes do not count,
// because cloud load balancers probe them from public ranges.
func routeOf(path string, matched bool) (Route, bool) {
	switch {
	case path == "/health" || path == "/live" || path == "/ready":
		return 0, false
	case underRoot(path, "/admin") || underRoot(path, "/api/v1/admin") || underRoot(path, "/api/v1/auth"):
		return RouteAdmin, true
	case underRoot(path, "/api") || underRoot(path, "/mcp") || underRoot(path, "/metrics"):
		return RouteAPI, true
	case matched:
		// Every registered route outside the API is a package route.
		return RoutePackage, true
	default:
		return RoutePortal, true
	}
}

// underRoot reports whether path is root or lies below it.
func underRoot(path, root string) bool {
	rest, found := strings.CutPrefix(path, root)
	return found && (rest == "" || rest[0] == '/')
}
