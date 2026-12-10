package exposure

import (
	"net/netip"
	"testing"
)

func TestPublicClassifiesClientAddresses(t *testing.T) {
	attached := []netip.Prefix{
		// A campus network with public IPv4 addresses that this machine sits on.
		netip.MustParsePrefix("198.51.100.0/25"),
		// The global IPv6 prefix of this machine's LAN.
		netip.MustParsePrefix("2001:db8:aa:1::/64"),
	}
	for _, test := range []struct {
		name    string
		address string
		public  bool
	}{
		{"public IPv4", "203.0.113.10", true},
		{"public IPv4 outside 172.16.0.0/12", "172.32.0.1", true},
		{"RFC 1918 10.0.0.0/8", "10.1.2.3", false},
		{"RFC 1918 172.16.0.0/12", "172.31.255.254", false},
		{"RFC 1918 192.168.0.0/16", "192.168.1.20", false},
		{"IPv4 loopback", "127.0.0.1", false},
		{"IPv4 link-local", "169.254.10.20", false},
		{"carrier-grade NAT and Tailscale", "100.64.0.1", false},
		{"end of 100.64.0.0/10", "100.127.255.254", false},
		{"just above 100.64.0.0/10", "100.128.0.1", true},
		{"unspecified", "0.0.0.0", false},
		{"broadcast", "255.255.255.255", false},
		{"IPv4 multicast", "224.0.0.251", false},
		{"public IPv6", "2606:4700:4700::1111", true},
		{"unique local fc00::/7", "fd12:3456:789a::1", false},
		{"IPv6 loopback", "::1", false},
		{"IPv6 link-local", "fe80::1", false},
		{"IPv6 link-local with a zone", "fe80::1%eth0", false},
		{"IPv6 multicast", "ff02::1", false},
		{"IPv4-mapped public", "::ffff:203.0.113.10", true},
		{"IPv4-mapped RFC 1918", "::ffff:192.168.1.20", false},
		{"IPv4-mapped loopback", "::ffff:127.0.0.1", false},
		{"IPv4-mapped link-local", "::ffff:169.254.10.20", false},
		{"IPv4-mapped carrier-grade NAT", "::ffff:100.100.1.1", false},
		{"on a public network this machine is attached to", "198.51.100.20", false},
		{"IPv4-mapped, on an attached network", "::ffff:198.51.100.20", false},
		{"next to an attached network", "198.51.100.200", true},
		{"on this machine's IPv6 LAN prefix", "2001:db8:aa:1::50", false},
		{"another IPv6 prefix of the same site", "2001:db8:aa:2::50", true},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := Public(netip.MustParseAddr(test.address), attached); got != test.public {
				t.Fatalf("Public(%s) = %v, want %v", test.address, got, test.public)
			}
		})
	}
	if Public(netip.Addr{}, nil) {
		t.Fatal("an invalid address counts as public")
	}
}

func TestNetworkOfNamesTheRecordedNetworkOnly(t *testing.T) {
	for address, want := range map[string]string{
		"203.0.113.77":              "203.0.113.0/24",
		"198.51.100.255":            "198.51.100.0/24",
		"2606:4700:4700:1234::abcd": "2606:4700:4700::/48",
		"2001:db8:aa:ffff:1:2:3:4":  "2001:db8:aa::/48",
	} {
		if got := networkOf(netip.MustParseAddr(address)).String(); got != want {
			t.Errorf("networkOf(%s) = %s, want %s", address, got, want)
		}
	}
}

func TestRouteOfNamesEachKindAndSkipsProbes(t *testing.T) {
	for _, test := range []struct {
		path    string
		matched bool
		route   Route
		counted bool
	}{
		{"/health", true, 0, false},
		{"/live", true, 0, false},
		{"/ready", true, 0, false},
		{"/pypi/simple/requests/", true, RoutePackage, true},
		{"/p/team/npm/left-pad", true, RoutePackage, true},
		{"/v2/library/alpine/manifests/3", true, RoutePackage, true},
		{"/_depsilo/relay/v1", true, RoutePackage, true},
		{"/ccache/v1/team/ab/cd", true, RoutePackage, true},
		{"/", false, RoutePortal, true},
		{"/assets/index.js", false, RoutePortal, true},
		{"/wp-login.php", false, RoutePortal, true},
		{"/healthz", false, RoutePortal, true},
		{"/admin", false, RouteAdmin, true},
		{"/admin/upstreams", false, RouteAdmin, true},
		{"/api/v1/admin/dashboard", true, RouteAdmin, true},
		{"/api/v1/auth/login", true, RouteAdmin, true},
		{"/api/v1/stats", true, RouteAPI, true},
		{"/api/v1/unknown", false, RouteAPI, true},
		{"/mcp", true, RouteAPI, true},
		{"/metrics", true, RouteAPI, true},
		{"/administrator", false, RoutePortal, true},
		{"/apiary", false, RoutePortal, true},
	} {
		route, counted := routeOf(test.path, test.matched)
		if route != test.route || counted != test.counted {
			t.Errorf("routeOf(%q, %v) = (%v, %v), want (%v, %v)", test.path, test.matched, route, counted, test.route, test.counted)
		}
	}
	if got := (RouteAdmin | RoutePackage | RouteAPI).String(); got != "package,api,admin" {
		t.Fatalf("route set = %q, want package,api,admin", got)
	}
}
