package server

import (
	"context"
	"fmt"
	"strings"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/blocklist"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/ecosystem"
	"depsilo/internal/egress"
	"depsilo/internal/quarantine"
	"depsilo/internal/upstream"
)

// blocklistRuntime is the known-malicious dataset of this instance. Without a
// store the blocklist is turned off; without a syncer nothing is downloaded.
type blocklistRuntime struct {
	store  *blocklist.Store
	syncer *blocklist.Syncer
	mode   quarantine.Mode
	// served lists the dataset ecosystems this instance serves, which decides
	// what it syncs.
	served []string
}

func openBlocklist(cfg *config.Config, database *gorm.DB, servedEcosystems []string, policy egress.Policy) (*blocklistRuntime, error) {
	runtime := &blocklistRuntime{
		mode: quarantine.ModeBlock,
		// Extra indexes serve PyPI packages.
		served: blocklist.ServedEcosystems(servedEcosystems, len(cfg.ExtraIndexes) > 0),
	}
	settings := blocklist.Config(cfg.SupplyChain.Blocklist)
	if !settings.IsEnabled() {
		zap.L().Info("malicious-package blocklist disabled by config")
		return runtime, nil
	}
	switch settings.Mode {
	case "", "block":
	case "warn":
		runtime.mode = quarantine.ModeWarn
	default:
		return nil, fmt.Errorf("blocklist: unsupported mode %q (want block | warn)", settings.Mode)
	}
	runtime.store = blocklist.NewStore(database)
	// An isolated instance keeps checking against its last synced data
	// but never downloads the dataset: it has no syncer.
	syncer, err := newBlocklistSyncer(cfg, runtime.store, runtime.served, policy)
	if err != nil {
		return nil, err
	}
	runtime.syncer = syncer
	return runtime, nil
}

func (runtime *blocklistRuntime) enabled() bool { return runtime.store != nil }

// observeUse starts an ecosystem's downloads on its first use; nil without a
// syncer.
func (runtime *blocklistRuntime) observeUse() func(ecosystem string) {
	if runtime.syncer == nil {
		return nil
	}
	return runtime.syncer.NoteUse
}

// startupLine reads the persisted sync state for the startup summary.
func (runtime *blocklistRuntime) startupLine(ctx context.Context, offline bool) string {
	var states map[string]db.BlocklistFeed
	if runtime.enabled() {
		var err error
		if states, err = runtime.store.FeedStates(ctx); err != nil {
			zap.L().Warn("blocklist: read the sync state for the startup summary", zap.Error(err))
		}
	}
	return blocklistStartupLine(runtime.enabled(), offline, runtime.served, states)
}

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
		case upstream.FailureFakeIP, upstream.FailureSharedAddress, upstream.FailureReserved, upstream.FailurePrivate,
			upstream.FailureEgressProxy, upstream.FailureDNS, upstream.FailureTimeout, upstream.FailureTLS,
			upstream.FailureRefused, upstream.FailureNetwork:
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
