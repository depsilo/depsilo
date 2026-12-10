package server

import (
	"fmt"
	"net/http"
	"net/url"

	"go.uber.org/zap"

	"depsilo/internal/egress"
	"depsilo/internal/upstream"
)

// dataSyncClient is the client of a data-sync origin, the known-malicious
// blocklist mirror or the OSV API, and where its proxy came from.
type dataSyncClient struct {
	client      *http.Client
	proxySource egress.ProxySource
	// proxyOrigin is the proxy's scheme://host:port, without credentials, or
	// "" when the client connects directly.
	proxyOrigin string
}

// newDataSyncClient resolves the proxy of a data-sync client once, by the
// precedence of egress.Policy.SyncProxyFor, and builds the client with the
// Upstream transport. An environment proxy that cannot be used is logged and
// ignored: an ambient setting never stops startup.
func newDataSyncClient(name, origin, own string, policy egress.Policy) (dataSyncClient, error) {
	proxy, source, warning := policy.SyncProxyFor(origin, own, environmentProxy)
	if warning != nil {
		zap.L().Warn(name+": the environment proxy is ignored", zap.Error(warning))
	}
	client, err := upstream.NewOriginClient(origin, proxy, policy)
	if err != nil {
		return dataSyncClient{}, fmt.Errorf("%s: %w", name, err)
	}
	return dataSyncClient{client: client, proxySource: source, proxyOrigin: urlOrigin(proxy)}, nil
}

// environmentProxy answers as net/http does for a request to target:
// HTTPS_PROXY or HTTP_PROXY by the target's scheme, unless NO_PROXY matches
// it or it is a loopback host.
func environmentProxy(target *url.URL) (*url.URL, error) {
	return http.ProxyFromEnvironment(&http.Request{URL: target})
}

// urlOrigin returns scheme://host[:port] of raw, without credentials, path or
// query, or "" when raw is empty or unreadable.
func urlOrigin(raw string) string {
	parsed, err := url.Parse(raw)
	if raw == "" || err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return ""
	}
	return (&url.URL{Scheme: parsed.Scheme, Host: parsed.Host}).String()
}
