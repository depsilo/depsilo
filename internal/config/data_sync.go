package config

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"depsilo/internal/egress"
)

// MinBlocklistSyncInterval is the shortest supply_chain.blocklist.sync_interval:
// how often each activated ecosystem checks its change feed. This package
// cannot import internal/blocklist, so a server test keeps it equal to
// blocklist.MinSyncInterval.
const MinBlocklistSyncInterval = 15 * time.Minute

// validateDataSyncSources checks the two data-sync clients at load: the
// known-malicious blocklist sync and the OSV vulnerability scanner. A proxy
// written without a scheme would otherwise fail startup with a parse error,
// or be ignored silently, and a source URL with a query would lose it when
// the sync appends its paths. Errors name the key and never echo a URL, which
// may carry credentials.
func validateDataSyncSources(cfg *Config) error {
	blocklist := &cfg.SupplyChain.Blocklist
	blocklist.Proxy = strings.TrimSpace(blocklist.Proxy)
	blocklist.MirrorURL = strings.TrimSpace(blocklist.MirrorURL)
	blocklist.SyncInterval = strings.TrimSpace(blocklist.SyncInterval)
	cfg.Security.Proxy = strings.TrimSpace(cfg.Security.Proxy)
	cfg.Security.OSVURL = strings.TrimSpace(cfg.Security.OSVURL)

	for _, proxy := range []struct{ key, value string }{
		{"supply_chain.blocklist.proxy", blocklist.Proxy},
		{"security.proxy", cfg.Security.Proxy},
	} {
		if proxy.value == "" {
			continue
		}
		if err := egress.ValidateProxyURL(proxy.value); err != nil {
			return fmt.Errorf("%s: %w", proxy.key, err)
		}
	}
	for _, source := range []struct{ key, value string }{
		{"supply_chain.blocklist.mirror_url", blocklist.MirrorURL},
		{"security.osv_api_url", cfg.Security.OSVURL},
	} {
		if source.value == "" {
			continue
		}
		if err := validateDataSourceURL(source.value); err != nil {
			return fmt.Errorf("%s: %w", source.key, err)
		}
	}
	if blocklist.SyncInterval != "" {
		interval, err := time.ParseDuration(blocklist.SyncInterval)
		if err != nil {
			return fmt.Errorf("supply_chain.blocklist.sync_interval: %q is not a duration such as \"1h\"", blocklist.SyncInterval)
		}
		if interval < MinBlocklistSyncInterval {
			return fmt.Errorf("supply_chain.blocklist.sync_interval: %s is below the %s minimum", interval, MinBlocklistSyncInterval)
		}
	}
	return nil
}

// validateDataSourceURL accepts an absolute http or https URL with a host and
// without a query or fragment. A path (a mirror's base directory) and
// credentials are allowed.
func validateDataSourceURL(raw string) error {
	parsed, err := url.Parse(raw)
	if err != nil || !parsed.IsAbs() || parsed.Opaque != "" || parsed.Hostname() == "" ||
		(parsed.Scheme != "http" && parsed.Scheme != "https") {
		return errors.New("must be an absolute http:// or https:// URL with a host")
	}
	if parsed.RawQuery != "" || parsed.ForceQuery || parsed.Fragment != "" {
		return errors.New("must not contain a query or fragment")
	}
	return nil
}
