package contract

import "time"

// PublicClientRoute is a kind of route a client from a public network asked
// for: a package route; the public pages (Quick Start, Status; wire name
// "portal") and the web app's files; another API route, the MCP endpoint or
// metrics; or Admin, its pages, its API and sign-in. The liveness
// and readiness probes do not count.
type PublicClientRoute string

const (
	PublicClientRoutePackage PublicClientRoute = "package"
	PublicClientRoutePortal  PublicClientRoute = "portal"
	PublicClientRouteAPI     PublicClientRoute = "api"
	PublicClientRouteAdmin   PublicClientRoute = "admin"
)

// PublicClientNetwork is one public network, an IPv4 /24 or an IPv6 /48, that
// requests came from since the service started. A client address is never
// reported.
type PublicClientNetwork struct {
	Network     string              `json:"network"`
	FirstSeenAt time.Time           `json:"first_seen_at"`
	LastSeenAt  time.Time           `json:"last_seen_at"`
	Requests    int64               `json:"requests"`
	Routes      []PublicClientRoute `json:"routes"`
}

// PublicClientOther sums the requests from public networks beyond the ones
// listed.
type PublicClientOther struct {
	FirstSeenAt time.Time           `json:"first_seen_at"`
	LastSeenAt  time.Time           `json:"last_seen_at"`
	Requests    int64               `json:"requests"`
	Routes      []PublicClientRoute `json:"routes"`
}

// PublicClientAcknowledgement records that an administrator accepted that
// the instance is reachable from public networks. By is the administrator's
// user name at the time.
type PublicClientAcknowledgement struct {
	By string    `json:"by"`
	At time.Time `json:"at"`
}

// PublicClients is the public_clients field of GET /admin/dashboard, and it
// answers GET /admin/public-clients and the POST and DELETE of
// /admin/public-clients/acknowledgement. Networks lists at most 32 networks,
// most recently seen first; the record lives in the running process and
// starts empty at every start. The acknowledgement is durable.
type PublicClients struct {
	Networks        []PublicClientNetwork        `json:"networks"`
	Other           *PublicClientOther           `json:"other" tstype:"PublicClientOther | null,required"`
	Acknowledgement *PublicClientAcknowledgement `json:"acknowledgement" tstype:"PublicClientAcknowledgement | null,required"`
}
