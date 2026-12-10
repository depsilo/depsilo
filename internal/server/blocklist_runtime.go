package server

import (
	"fmt"
	"strings"
	"time"

	"go.uber.org/zap"

	"depsilo/internal/blocklist"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/ecosystem"
	"depsilo/internal/egress"
	"depsilo/internal/upstream"
)

// newBlocklistSyncer builds the known-malicious dataset sync for the served
// dataset ecosystems, or returns nil in isolated mode and when none is
// served: then nothing is ever downloaded. Its client uses the Upstream
// transport with the data-sync proxy precedence.
func newBlocklistSyncer(cfg *config.Config, store *blocklist.Store, served []string, policy egress.Policy) (*blocklist.Syncer, error) {
	settings := cfg.SupplyChain.Blocklist
	if cfg.Offline.Enabled {
		zap.L().Info("blocklist sync disabled in isolated mode; checks use the last synced data")
		return nil, nil
	}
	if len(served) == 0 {
		zap.L().Info("blocklist sync idle: no served ecosystem has a known-malicious dataset")
		return nil, nil
	}
	source := strings.TrimRight(settings.MirrorURL, "/")
	if source == "" {
		source = blocklist.DefaultMirrorURL
	}
	interval := blocklist.DefaultSyncInterval
	if settings.SyncInterval != "" {
		parsed, err := time.ParseDuration(settings.SyncInterval)
		if err != nil {
			return nil, fmt.Errorf("blocklist: sync_interval: %w", err)
		}
		interval = parsed
	}
	client, err := newDataSyncClient("blocklist sync", source, settings.Proxy, policy)
	if err != nil {
		return nil, err
	}
	syncer, err := blocklist.NewSyncer(store, blocklist.Options{
		Source:      source,
		Client:      client.client,
		ProxySource: client.proxySource,
		ProxyOrigin: client.proxyOrigin,
		Interval:    interval,
		Served:      served,
		Classify:    func(err error) string { return upstream.ClassifyFailure(err).Code },
	})
	if err != nil {
		return nil, err
	}
	if strings.HasPrefix(source, "http://") {
		zap.L().Warn("blocklist: the mirror is plain http; the dataset could be altered on the way",
			zap.String("source", urlOrigin(source)))
	}
	zap.L().Info("blocklist sync enabled; each ecosystem's data downloads when it is first used",
		zap.String("source", urlOrigin(source)),
		zap.String("proxy_source", string(client.proxySource)),
		zap.String("proxy", client.proxyOrigin),
		zap.Strings("served", served),
		zap.Duration("check_interval", interval),
	)
	return syncer, nil
}

// blocklistStartupLine is the startup summary's one line about the
// known-malicious dataset, from the persisted sync state.
func blocklistStartupLine(enabled, offline bool, served []string, states map[string]db.BlocklistFeed) string {
	const prefix = "Known-malicious blocklist: "
	switch {
	case !enabled:
		return prefix + "off (supply_chain.blocklist.enabled = false)"
	case offline:
		var newest *time.Time
		for _, st := range states {
			if st.DataAsOf != nil && (newest == nil || st.DataAsOf.After(*newest)) {
				newest = st.DataAsOf
			}
		}
		asOf := "none"
		if newest != nil {
			asOf = newest.UTC().Format("2006-01-02")
		}
		return prefix + "isolated mode, checks use data as of " + asOf
	case len(served) == 0:
		return prefix + "no served ecosystem has a dataset"
	}
	var current, failing []string
	failingKind := ""
	for _, name := range served {
		st := states[name]
		switch {
		case st.ActivatedAt != nil && st.LastError != "":
			failing = append(failing, displayName(name))
			if failingKind == "" {
				failingKind = st.ErrorKind
			}
		case st.ImportedAt != nil:
			current = append(current, displayName(name))
		}
	}
	if len(failing) > 0 {
		hint := "see the blocklist status in Admin"
		switch failingKind {
		case "egress_fake_ip", "egress_shared_address", "egress_reserved", "egress_private", "egress_proxy",
			"dns", "timeout", "tls", "connection_refused", "network":
			hint = "set [egress] upstream_proxy or supply_chain.blocklist.mirror_url"
		}
		return fmt.Sprintf("%slast sync failed for %s (%s): %s", prefix, strings.Join(failing, ", "), failingKind, hint)
	}
	switch {
	case len(current) == 0:
		return prefix + "each ecosystem's data downloads when it is first used; packages are served meanwhile"
	case len(current) == len(served):
		return prefix + "current for " + strings.Join(current, ", ")
	}
	return prefix + "current for " + strings.Join(current, ", ") + "; others download when first used"
}

// displayName is the dataset's own name for an ecosystem, such as PyPI.
func displayName(name string) string {
	if osv := ecosystem.OSVNameFor(name); osv != "" {
		return osv
	}
	return name
}
