package exposure

import (
	"context"
	"net"
	"net/netip"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"gorm.io/gorm"
)

const (
	// maxNetworks bounds the record. Requests from networks beyond it are
	// counted together.
	maxNetworks = 32
	// attachedMaxAge is how old the list of this machine's interface
	// networks may be when a public-looking client address is checked
	// against it.
	attachedMaxAge = 30 * time.Second
	// firstSightingMaxAge bounds that age before a network is recorded for
	// the first time, so an address this machine took a moment ago, such as
	// a new IPv6 prefix on its own LAN, does not make that LAN public.
	firstSightingMaxAge = time.Second
)

// guide is the part of the deployment guide the log line points to.
const guide = "docs/deployment.md#instances-reachable-from-the-internet"

// Monitor records the public networks that clients reach this instance from
// and keeps the administrator's acknowledgement of that exposure. A nil
// Monitor reports an empty record and no acknowledgement.
type Monitor struct {
	db         *gorm.DB
	interfaces func() ([]net.Addr, error)
	now        func() time.Time

	attached   atomic.Pointer[attachedNetworks]
	refreshing atomic.Bool

	mu       sync.Mutex
	networks map[netip.Prefix]*Activity
	other    Activity
	logged   bool
}

// attachedNetworks is one read of the networks this machine's interfaces are
// attached to.
type attachedNetworks struct {
	prefixes []netip.Prefix
	readAt   time.Time
}

// Activity is what clients from public networks did: when they were first
// and last seen, how many requests they sent, and the kinds of route they
// asked for.
type Activity struct {
	FirstSeen time.Time
	LastSeen  time.Time
	Requests  int64
	Routes    Route
}

func (a *Activity) add(at time.Time, route Route) {
	if a.Requests == 0 {
		a.FirstSeen = at
	}
	a.LastSeen = at
	a.Requests++
	a.Routes |= route
}

// NetworkActivity is the activity of one public network, an IPv4 /24 or an
// IPv6 /48.
type NetworkActivity struct {
	Network netip.Prefix
	Activity
}

// Report is what a Monitor knows: the public networks clients came from
// since the process started, most recently seen first, the requests from
// networks beyond the recorded ones, and the acknowledgement.
type Report struct {
	Networks        []NetworkActivity
	Other           *Activity
	Acknowledgement *Acknowledgement
}

// NewMonitor returns a Monitor that keeps its acknowledgement in database.
// It reads the networks of this machine's interfaces now and again later,
// when a public-looking client needs them.
func NewMonitor(database *gorm.DB) *Monitor {
	return newMonitor(database, net.InterfaceAddrs, time.Now)
}

func newMonitor(database *gorm.DB, interfaces func() ([]net.Addr, error), now func() time.Time) *Monitor {
	monitor := &Monitor{
		db:         database,
		interfaces: interfaces,
		now:        now,
		networks:   make(map[netip.Prefix]*Activity),
	}
	if err := monitor.readAttached(); err != nil {
		zap.L().Warn("public client notice: list the networks of this machine's interfaces; until a later read succeeds, clients on those networks with public addresses count as public",
			zap.Error(err))
	}
	return monitor
}

// Middleware records the client of each request that comes from a public
// network, as gin's ClientIP reports it, so [server] trusted_proxies decides
// whether a forwarded address counts. It never answers a request itself.
func (m *Monitor) Middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if route, counted := routeOf(c.Request.URL.Path, c.FullPath() != ""); counted {
			if address, err := netip.ParseAddr(c.ClientIP()); err == nil {
				m.observe(address, route)
			}
		}
		c.Next()
	}
}

func (m *Monitor) observe(address netip.Addr, route Route) {
	address = address.Unmap().WithZone("")
	// The fixed ranges first, so a private client never needs the interfaces.
	if !Public(address, nil) || !Public(address, m.attachedNetworks(attachedMaxAge)) {
		return
	}
	network := networkOf(address)
	m.mu.Lock()
	known := m.networks[network] != nil || len(m.networks) >= maxNetworks
	m.mu.Unlock()
	if !known && !Public(address, m.attachedNetworks(firstSightingMaxAge)) {
		return
	}

	now := m.now()
	m.mu.Lock()
	entry := m.networks[network]
	if entry == nil {
		if len(m.networks) < maxNetworks {
			entry = &Activity{}
			m.networks[network] = entry
		} else {
			entry = &m.other
		}
	}
	entry.add(now, route)
	first := !m.logged
	m.logged = true
	m.mu.Unlock()
	if first {
		m.logFirstSighting(network, route)
	}
}

// logFirstSighting writes the one line per process about public clients: a
// warning, or information once an administrator has acknowledged the
// exposure. It names the network, never the address.
func (m *Monitor) logFirstSighting(network netip.Prefix, route Route) {
	fields := []zap.Field{zap.String("network", network.String()), zap.String("route", route.String())}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if acknowledgement, err := m.acknowledgement(ctx); err == nil && acknowledgement != nil {
		zap.L().Info("a client from a public network reached this instance; an administrator acknowledged that it is reachable from the internet",
			append(fields, zap.String("acknowledged_by", acknowledgement.By), zap.Time("acknowledged_at", acknowledgement.At))...)
		return
	}
	zap.L().Warn("a client from a public network reached this instance: anyone who can reach it can download packages through it at this server's bandwidth cost and read its Quick Start and Status pages. Restrict access with a firewall, a VPN or a reverse proxy, or acknowledge the exposure in Admin if it is intended",
		append(fields, zap.String("guide", guide))...)
}

// attachedNetworks returns the networks of this machine's interfaces, read
// again first when the last read is older than maxAge. Only a public-looking
// client asks, so an instance whose clients are all private never reads them
// again. One goroutine reads at a time; the others use the previous read.
func (m *Monitor) attachedNetworks(maxAge time.Duration) []netip.Prefix {
	current := m.attached.Load()
	if m.now().Sub(current.readAt) < maxAge || !m.refreshing.CompareAndSwap(false, true) {
		return current.prefixes
	}
	defer m.refreshing.Store(false)
	if err := m.readAttached(); err != nil {
		zap.L().Debug("public client notice: list the networks of this machine's interfaces", zap.Error(err))
	}
	return m.attached.Load().prefixes
}

// readAttached reads the networks of this machine's interfaces. A failed
// read keeps the networks read before, so serving never depends on it.
func (m *Monitor) readAttached() error {
	read := &attachedNetworks{readAt: m.now()}
	addresses, err := m.interfaces()
	if err == nil {
		read.prefixes = interfaceNetworks(addresses)
	} else if previous := m.attached.Load(); previous != nil {
		read.prefixes = previous.prefixes
	}
	m.attached.Store(read)
	return err
}

// interfaceNetworks turns the entries of net.InterfaceAddrs into networks:
// each address with its own prefix length. An entry without a length stands
// for its address alone. A zero-length prefix is left out: it would make
// every address local.
func interfaceNetworks(addresses []net.Addr) []netip.Prefix {
	networks := make([]netip.Prefix, 0, len(addresses))
	for _, entry := range addresses {
		var network netip.Prefix
		switch value := entry.(type) {
		case *net.IPNet:
			address, ok := netip.AddrFromSlice(value.IP)
			ones, bits := value.Mask.Size()
			if !ok || bits == 0 {
				continue
			}
			if address.Is4In6() && bits == 128 {
				ones -= 96
			}
			network = netip.PrefixFrom(address.Unmap(), ones).Masked()
		case *net.IPAddr:
			address, ok := netip.AddrFromSlice(value.IP)
			if !ok {
				continue
			}
			address = address.Unmap()
			network = netip.PrefixFrom(address, address.BitLen())
		default:
			parsed, err := netip.ParsePrefix(entry.String())
			if err != nil {
				continue
			}
			network = netip.PrefixFrom(parsed.Addr().Unmap().WithZone(""), parsed.Bits()).Masked()
		}
		if network.IsValid() && network.Bits() > 0 {
			networks = append(networks, network)
		}
	}
	return networks
}

// Report returns the record and the acknowledgement.
func (m *Monitor) Report(ctx context.Context) (Report, error) {
	report := Report{Networks: []NetworkActivity{}}
	if m == nil {
		return report, nil
	}
	m.mu.Lock()
	for network, activity := range m.networks {
		report.Networks = append(report.Networks, NetworkActivity{Network: network, Activity: *activity})
	}
	if m.other.Requests > 0 {
		other := m.other
		report.Other = &other
	}
	m.mu.Unlock()
	slices.SortFunc(report.Networks, func(a, b NetworkActivity) int {
		if order := b.LastSeen.Compare(a.LastSeen); order != 0 {
			return order
		}
		return a.Network.Addr().Compare(b.Network.Addr())
	})
	acknowledgement, err := m.acknowledgement(ctx)
	if err != nil {
		return Report{}, err
	}
	report.Acknowledgement = acknowledgement
	return report, nil
}
