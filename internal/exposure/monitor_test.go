package exposure

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"
	"gorm.io/gorm"

	"depsilo/internal/db"
)

// fakeHost is a machine whose interface networks a test sets.
type fakeHost struct {
	mu      sync.Mutex
	entries []net.Addr
	err     error
	reads   int
}

func newFakeHost(t *testing.T, cidrs ...string) *fakeHost {
	host := &fakeHost{}
	host.set(t, cidrs...)
	return host
}

func (h *fakeHost) set(t *testing.T, cidrs ...string) {
	t.Helper()
	entries := make([]net.Addr, 0, len(cidrs))
	for _, cidr := range cidrs {
		address, network, err := net.ParseCIDR(cidr)
		if err != nil {
			t.Fatal(err)
		}
		network.IP = address
		entries = append(entries, network)
	}
	h.mu.Lock()
	h.entries = entries
	h.mu.Unlock()
}

func (h *fakeHost) interfaceAddrs() ([]net.Addr, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.reads++
	return h.entries, h.err
}

func (h *fakeHost) readCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.reads
}

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(step time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(step)
	c.mu.Unlock()
}

var clockStart = time.Date(2026, 12, 11, 8, 0, 0, 0, time.UTC)

// newServingEngine routes like the server does: registered package and API
// routes, the probes, and a fallback for everything else.
func newServingEngine(t *testing.T, monitor *Monitor, trustedProxies []string) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	if err := engine.SetTrustedProxies(trustedProxies); err != nil {
		t.Fatal(err)
	}
	engine.Use(monitor.Middleware())
	ok := func(c *gin.Context) { c.Status(http.StatusOK) }
	for _, path := range []string{"/health", "/live", "/ready", "/pypi/*path", "/api/v1/stats", "/api/v1/admin/dashboard"} {
		engine.GET(path, ok)
	}
	engine.NoRoute(ok)
	return engine
}

func send(t *testing.T, engine *gin.Engine, client, path, forwardedFor string) {
	t.Helper()
	request := httptest.NewRequest(http.MethodGet, path, nil)
	request.RemoteAddr = net.JoinHostPort(client, "40000")
	if forwardedFor != "" {
		request.Header.Set("X-Forwarded-For", forwardedFor)
	}
	response := httptest.NewRecorder()
	engine.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("GET %s from %s answered %d", path, client, response.Code)
	}
}

func report(t *testing.T, monitor *Monitor) Report {
	t.Helper()
	got, err := monitor.Report(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func networkNames(report Report) []string {
	names := make([]string, 0, len(report.Networks))
	for _, network := range report.Networks {
		names = append(names, network.Network.String())
	}
	return names
}

func newTestDatabase(t *testing.T) *gorm.DB {
	t.Helper()
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "exposure.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if sqlDatabase, err := database.DB(); err == nil {
			_ = sqlDatabase.Close()
		}
	})
	return database
}

func TestMonitorCountsAForwardedAddressOnlyThroughATrustedProxy(t *testing.T) {
	for _, test := range []struct {
		name           string
		trustedProxies []string
		want           []string
	}{
		{"without trusted_proxies the proxy is the client", nil, []string{}},
		{"a trusted proxy forwards the client address", []string{"127.0.0.1/32"}, []string{"203.0.113.0/24"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			clock := &fakeClock{now: clockStart}
			monitor := newMonitor(nil, newFakeHost(t, "127.0.0.1/8", "192.168.1.10/24").interfaceAddrs, clock.Now)
			send(t, newServingEngine(t, monitor, test.trustedProxies), "127.0.0.1", "/pypi/simple/requests/", "203.0.113.10")
			if got := networkNames(report(t, monitor)); strings.Join(got, " ") != strings.Join(test.want, " ") {
				t.Fatalf("networks = %v, want %v", got, test.want)
			}
		})
	}
}

func TestMonitorRecordsPublicNetworksWithTheirRoutes(t *testing.T) {
	clock := &fakeClock{now: clockStart}
	host := newFakeHost(t, "127.0.0.1/8", "192.168.1.10/24", "198.51.100.10/24", "2001:db8:aa:1::10/64")
	monitor := newMonitor(nil, host.interfaceAddrs, clock.Now)
	engine := newServingEngine(t, monitor, nil)

	for _, visit := range []struct{ client, path string }{
		{"203.0.113.10", "/pypi/simple/requests/"},
		{"192.168.1.20", "/pypi/simple/requests/"},
		{"100.101.102.103", "/pypi/simple/requests/"},
		{"198.51.100.20", "/pypi/simple/requests/"},
		{"2001:db8:aa:1::50", "/pypi/simple/requests/"},
		{"203.0.113.10", "/health"},
		{"203.0.113.10", "/ready"},
		{"203.0.113.10", "/live"},
		{"203.0.113.99", "/api/v1/stats"},
		{"2606:4700:4700::1111", "/"},
		{"203.0.113.10", "/admin/upstreams"},
		{"2606:4700:4700:1::1", "/api/v1/admin/dashboard"},
	} {
		clock.Advance(time.Second)
		send(t, engine, visit.client, visit.path, "")
	}

	got := report(t, monitor)
	if strings.Join(networkNames(got), " ") != "2606:4700:4700::/48 203.0.113.0/24" {
		t.Fatalf("networks = %v, want the IPv6 /48 seen last, then the IPv4 /24", networkNames(got))
	}
	ipv6, ipv4 := got.Networks[0], got.Networks[1]
	if ipv4.Requests != 3 || !ipv4.FirstSeen.Equal(clockStart.Add(time.Second)) || !ipv4.LastSeen.Equal(clockStart.Add(11*time.Second)) {
		t.Fatalf("IPv4 network = %+v, want 3 requests from 08:00:01 to 08:00:11; probes do not count", ipv4)
	}
	if ipv4.Routes != RoutePackage|RouteAPI|RouteAdmin {
		t.Fatalf("IPv4 routes = %s, want package,api,admin", ipv4.Routes)
	}
	if ipv6.Requests != 2 || ipv6.Routes != RoutePortal|RouteAdmin {
		t.Fatalf("IPv6 network = %+v, want 2 requests to the public pages and Admin", ipv6)
	}
	if got.Other != nil || got.Acknowledgement != nil {
		t.Fatalf("report = %+v, want no overflow and no acknowledgement", got)
	}
}

func TestMonitorBoundsTheRecordAndCountsTheRestTogether(t *testing.T) {
	clock := &fakeClock{now: clockStart}
	monitor := newMonitor(nil, newFakeHost(t, "127.0.0.1/8").interfaceAddrs, clock.Now)
	engine := newServingEngine(t, monitor, nil)
	for network := range maxNetworks + 8 {
		for range 2 {
			clock.Advance(time.Second)
			send(t, engine, fmt.Sprintf("203.0.%d.7", network), "/pypi/simple/requests/", "")
		}
	}

	got := report(t, monitor)
	if len(got.Networks) != maxNetworks {
		t.Fatalf("recorded %d networks, want %d", len(got.Networks), maxNetworks)
	}
	if got.Networks[0].Network.String() != "203.0.31.0/24" || got.Networks[len(got.Networks)-1].Network.String() != "203.0.0.0/24" {
		t.Fatalf("networks = %v, want the first 32 networks, most recently seen first", networkNames(got))
	}
	firstOverflow := clockStart.Add(time.Duration(2*maxNetworks+1) * time.Second)
	if got.Other == nil || got.Other.Requests != 16 || got.Other.Routes != RoutePackage ||
		!got.Other.FirstSeen.Equal(firstOverflow) || !got.Other.LastSeen.Equal(clockStart.Add(80*time.Second)) {
		t.Fatalf("other = %+v, want 16 package requests from %s to 08:01:20", got.Other, firstOverflow.Format(time.TimeOnly))
	}
}

func observeLogs(t *testing.T) *observer.ObservedLogs {
	t.Helper()
	core, logs := observer.New(zapcore.DebugLevel)
	restore := zap.ReplaceGlobals(zap.New(core))
	t.Cleanup(restore)
	return logs
}

func TestMonitorLogsTheFirstPublicClientOncePerProcess(t *testing.T) {
	database := newTestDatabase(t)
	logs := observeLogs(t)
	clock := &fakeClock{now: clockStart}
	monitor := newMonitor(database, newFakeHost(t, "127.0.0.1/8", "192.168.1.10/24").interfaceAddrs, clock.Now)
	engine := newServingEngine(t, monitor, nil)

	send(t, engine, "192.168.1.20", "/pypi/simple/requests/", "")
	if logs.Len() != 0 {
		t.Fatalf("a private client was logged: %v", logs.All())
	}
	send(t, engine, "203.0.113.10", "/pypi/simple/requests/", "")
	send(t, engine, "203.0.113.10", "/", "")
	send(t, engine, "198.51.100.7", "/admin", "")

	warnings := logs.FilterLevelExact(zapcore.WarnLevel).All()
	if len(warnings) != 1 || logs.Len() != 1 {
		t.Fatalf("logged %v, want exactly one warning", logs.All())
	}
	fields := warnings[0].ContextMap()
	if fields["network"] != "203.0.113.0/24" || fields["route"] != "package" || fields["guide"] != guide {
		t.Fatalf("warning fields = %v, want the network, the route kind and the guide", fields)
	}
	for _, phrase := range []string{"bandwidth", "firewall", "VPN", "reverse proxy", "acknowledge"} {
		if !strings.Contains(warnings[0].Message, phrase) {
			t.Fatalf("warning %q does not say %q", warnings[0].Message, phrase)
		}
	}
	assertNoClientAddress(t, logs, "203.0.113.10", "198.51.100.7")
}

func TestMonitorLogsTheFirstPublicClientAtInfoOnceAcknowledged(t *testing.T) {
	database := newTestDatabase(t)
	clock := &fakeClock{now: clockStart}
	host := newFakeHost(t, "127.0.0.1/8")
	if _, err := newMonitor(database, host.interfaceAddrs, clock.Now).Acknowledge(context.Background(), Actor{UserID: 1, Username: "ops", ClientIP: "192.168.1.5"}); err != nil {
		t.Fatal(err)
	}
	// A later process reads the acknowledgement from the database.
	logs := observeLogs(t)
	monitor := newMonitor(database, host.interfaceAddrs, clock.Now)
	engine := newServingEngine(t, monitor, nil)
	send(t, engine, "203.0.113.10", "/api/v1/stats", "")
	send(t, engine, "203.0.113.11", "/api/v1/stats", "")

	if warnings := logs.FilterLevelExact(zapcore.WarnLevel).Len(); warnings != 0 || logs.Len() != 1 {
		t.Fatalf("logged %v, want one information line", logs.All())
	}
	entry := logs.All()[0]
	if entry.Level != zapcore.InfoLevel {
		t.Fatalf("level = %s, want info", entry.Level)
	}
	fields := entry.ContextMap()
	if fields["network"] != "203.0.113.0/24" || fields["route"] != "api" || fields["acknowledged_by"] != "ops" {
		t.Fatalf("fields = %v, want the network, the route kind and who acknowledged", fields)
	}
	assertNoClientAddress(t, logs, "203.0.113.10", "203.0.113.11")
}

func assertNoClientAddress(t *testing.T, logs *observer.ObservedLogs, addresses ...string) {
	t.Helper()
	for _, entry := range logs.All() {
		text := fmt.Sprint(entry.Message, entry.ContextMap())
		for _, address := range addresses {
			if strings.Contains(text, address) {
				t.Fatalf("log entry %q names the client address %s", text, address)
			}
		}
	}
}

func TestMonitorRereadsInterfaceNetworksWhenAddressesChange(t *testing.T) {
	clock := &fakeClock{now: clockStart}
	host := newFakeHost(t, "127.0.0.1/8", "192.168.1.10/24")
	monitor := newMonitor(nil, host.interfaceAddrs, clock.Now)
	engine := newServingEngine(t, monitor, nil)

	// The LAN gets a new IPv6 prefix; this machine takes an address in it.
	host.set(t, "127.0.0.1/8", "192.168.1.10/24", "2001:db8:aa:2::10/64")
	clock.Advance(2 * time.Second)
	send(t, engine, "2001:db8:aa:2::50", "/pypi/simple/requests/", "")
	if got := networkNames(report(t, monitor)); len(got) != 0 {
		t.Fatalf("networks = %v, want the new LAN prefix read before its first sighting", got)
	}

	// A public network that is recorded already is checked against a read at
	// most 30 seconds old.
	send(t, engine, "203.0.113.10", "/pypi/simple/requests/", "")
	host.set(t, "127.0.0.1/8", "192.168.1.10/24", "203.0.113.5/24")
	clock.Advance(10 * time.Second)
	send(t, engine, "203.0.113.11", "/pypi/simple/requests/", "")
	clock.Advance(30 * time.Second)
	send(t, engine, "203.0.113.12", "/pypi/simple/requests/", "")
	got := report(t, monitor)
	if len(got.Networks) != 1 || got.Networks[0].Requests != 2 {
		t.Fatalf("networks = %+v, want 203.0.113.0/24 counted until the next read", got.Networks)
	}

	// A private client never makes the monitor read the interfaces.
	reads := host.readCount()
	clock.Advance(time.Hour)
	send(t, engine, "192.168.1.20", "/pypi/simple/requests/", "")
	if host.readCount() != reads {
		t.Fatal("a private client made the monitor read the interface networks")
	}
}

func TestMonitorServesWhenTheInterfaceNetworksCannotBeRead(t *testing.T) {
	logs := observeLogs(t)
	clock := &fakeClock{now: clockStart}
	host := newFakeHost(t)
	host.err = errors.New("netlink: permission denied")
	monitor := newMonitor(nil, host.interfaceAddrs, clock.Now)
	if logs.FilterLevelExact(zapcore.WarnLevel).Len() != 1 {
		t.Fatalf("logged %v, want a warning that the interface networks are unknown", logs.All())
	}
	engine := newServingEngine(t, monitor, nil)
	clock.Advance(time.Minute)
	send(t, engine, "203.0.113.10", "/pypi/simple/requests/", "")
	send(t, engine, "192.168.1.20", "/pypi/simple/requests/", "")
	if got := networkNames(report(t, monitor)); strings.Join(got, " ") != "203.0.113.0/24" {
		t.Fatalf("networks = %v, want the public client recorded", got)
	}
}

func TestInterfaceNetworksKeepEachPrefix(t *testing.T) {
	got := interfaceNetworks([]net.Addr{
		&net.IPNet{IP: net.ParseIP("192.168.1.10"), Mask: net.CIDRMask(24, 32)},
		&net.IPNet{IP: net.ParseIP("2001:db8:aa:1::10"), Mask: net.CIDRMask(64, 128)},
		&net.IPNet{IP: net.ParseIP("198.51.100.10"), Mask: net.CIDRMask(120, 128)},
		&net.IPAddr{IP: net.ParseIP("203.0.113.5")},
		&net.IPNet{IP: net.ParseIP("10.0.0.1"), Mask: net.CIDRMask(0, 32)},
		&net.IPNet{IP: net.ParseIP("10.0.0.1"), Mask: net.IPMask{0xff, 0x00, 0xff, 0x00}},
	})
	want := []string{"192.168.1.0/24", "2001:db8:aa:1::/64", "198.51.100.0/24", "203.0.113.5/32"}
	if len(got) != len(want) {
		t.Fatalf("networks = %v, want %v", got, want)
	}
	for index := range want {
		if got[index].String() != want[index] {
			t.Fatalf("networks = %v, want %v", got, want)
		}
	}
}
