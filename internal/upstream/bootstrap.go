package upstream

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/ecosystem"
)

const (
	SeedMarkerKey       = "upstreams_seeded_v1"
	ActiveEcosystemsKey = "upstreams_active_ecosystems_v1"
	// seedOriginKey records that the persisted Upstreams are the built-in
	// defaults an instance without a config file serves from, not ones an
	// operator chose. Its only value is seedOriginBuiltIn.
	seedOriginKey     = "upstreams_seed_origin_v1"
	seedOriginBuiltIn = "builtin"
	// builtinRemovedKey holds a JSON array of "<ecosystem>/<name>" for the
	// built-in Upstreams an operator removed, by deleting or renaming the row
	// that held the name, so no start adds them again. Restoring an
	// ecosystem's built-ins clears its entries.
	builtinRemovedKey = "upstreams_builtin_removed_v1"
)

var supportedEcosystems = standardUpstreamNames()

var bootstrapMu sync.Mutex

type SeedSource struct {
	Ecosystem string
	Upstreams []config.UpstreamConfig
	// Builtin seeds the ecosystem's built-in Upstreams as rows that Depsilo
	// keeps equal to the running release (builtin_upstreams = true).
	Builtin bool
}

// builtinDefaults returns the running release's built-in Upstreams. Tests
// replace it to stand for another release.
var builtinDefaults = ecosystem.DefaultUpstreams

type BootstrapResult struct {
	ActiveEcosystems []string
}

// ReconcileBootstrap brings the persisted Upstreams in line with the explicit
// config sources and returns the ecosystems to serve.
//
// builtIn is non-nil only while no config file exists. Then, if no Upstream
// of a standard ecosystem is persisted yet, the instance seeds and serves
// builtIn, so package routes work before first-run setup. Once a config file
// exists (builtIn is nil), Upstreams seeded that way are removed and the
// config is imported as on a fresh database: the setup wizard's choice
// replaces the defaults instead of being merged into them.
func ReconcileBootstrap(database *gorm.DB, sources []SeedSource, builtIn []SeedSource) (BootstrapResult, error) {
	explicit, err := indexSeedSources(sources)
	if err != nil {
		return BootstrapResult{}, err
	}
	defaults, err := indexSeedSources(builtIn)
	if err != nil {
		return BootstrapResult{}, fmt.Errorf("built-in defaults: %w", err)
	}
	bootstrapMu.Lock()
	defer bootstrapMu.Unlock()

	active := make([]string, 0)
	err = database.Transaction(func(tx *gorm.DB) error {
		var marker db.ControlPlaneState
		markerErr := tx.First(&marker, "key = ?", SeedMarkerKey).Error
		if markerErr != nil && !errors.Is(markerErr, gorm.ErrRecordNotFound) {
			return fmt.Errorf("load seed marker: %w", markerErr)
		}
		seeded := markerErr == nil
		if seeded && marker.Value != "true" {
			return fmt.Errorf("invalid seed marker value %q", marker.Value)
		}
		fromBuiltIn, err := seededFromBuiltIn(tx)
		if err != nil {
			return err
		}
		if fromBuiltIn && builtIn == nil {
			if err := releaseBuiltInSeed(tx, explicit); err != nil {
				return err
			}
			seeded, fromBuiltIn = false, false
		}
		if builtIn != nil && !fromBuiltIn && len(explicit) == 0 {
			persisted, err := countStandardUpstreams(tx)
			if err != nil {
				return err
			}
			if persisted == 0 {
				// A new database: serve the built-in defaults.
				explicit, seeded = defaults, false
				if err := tx.Save(&db.ControlPlaneState{Key: seedOriginKey, Value: seedOriginBuiltIn}).Error; err != nil {
					return fmt.Errorf("save seed origin: %w", err)
				}
			}
		}
		if seeded {
			var state db.ControlPlaneState
			if err := tx.First(&state, "key = ?", ActiveEcosystemsKey).Error; err != nil {
				return fmt.Errorf("load active ecosystems: %w", err)
			}
			var stored []string
			if err := json.Unmarshal([]byte(state.Value), &stored); err != nil {
				return fmt.Errorf("decode active ecosystems: %w", err)
			}
			if stored == nil {
				return errors.New("decode active ecosystems: expected JSON array")
			}
			active, err = canonicalActive(stored)
			if err != nil {
				return err
			}
		} else {
			for _, ecosystem := range supportedEcosystems {
				src, configured := explicit[ecosystem]
				if configured && src.serves() {
					active = append(active, ecosystem)
				}
				if configured {
					if err := importSeedSource(tx, src); err != nil {
						return err
					}
				}
			}
		}

		if seeded {
			activeSet := make(map[string]bool, len(active))
			for _, name := range active {
				activeSet[name] = true
			}
			for _, ecosystem := range supportedEcosystems {
				src, configured := explicit[ecosystem]
				if !configured || activeSet[ecosystem] || !src.serves() {
					continue
				}
				if err := importSeedSource(tx, src); err != nil {
					return err
				}
				activeSet[ecosystem] = true
			}
			active = active[:0]
			for _, ecosystem := range supportedEcosystems {
				if activeSet[ecosystem] {
					active = append(active, ecosystem)
				}
			}
		}
		// Rows Depsilo manages follow the running release's built-ins.
		for _, ecosystem := range active {
			if err := reconcileBuiltinRows(tx, ecosystem); err != nil {
				return err
			}
		}
		for _, ecosystem := range active {
			var count int64
			if err := tx.Model(&db.UpstreamRecord{}).Where("adapter_type = ?", ecosystem).Count(&count).Error; err != nil {
				return err
			}
			if count == 0 {
				return fmt.Errorf("active ecosystem %s has no upstreams", ecosystem)
			}
		}
		encoded, err := json.Marshal(active)
		if err != nil {
			return err
		}
		if err := tx.Save(&db.ControlPlaneState{Key: SeedMarkerKey, Value: "true"}).Error; err != nil {
			return err
		}
		return tx.Save(&db.ControlPlaneState{Key: ActiveEcosystemsKey, Value: string(encoded)}).Error
	})
	if err != nil {
		return BootstrapResult{}, err
	}
	return BootstrapResult{ActiveEcosystems: append(make([]string, 0, len(active)), active...)}, nil
}

func seededFromBuiltIn(tx *gorm.DB) (bool, error) {
	var state db.ControlPlaneState
	err := tx.First(&state, "key = ?", seedOriginKey).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("load seed origin: %w", err)
	}
	if state.Value != seedOriginBuiltIn {
		return false, fmt.Errorf("invalid seed origin %q", state.Value)
	}
	return true, nil
}

func countStandardUpstreams(tx *gorm.DB) (int64, error) {
	var count int64
	if err := tx.Model(&db.UpstreamRecord{}).Where("adapter_type IN ?", supportedEcosystems).Count(&count).Error; err != nil {
		return 0, fmt.Errorf("count persisted upstreams: %w", err)
	}
	return count, nil
}

// releaseBuiltInSeed removes the built-in Upstreams and the seed state so the
// config can be imported as on a fresh database. Nobody can have edited those
// rows: no administrator exists before setup.
//
// A built-in that the config keeps (builtin_upstreams = true, as setup writes
// by default) stays as it is instead: importing it again would only give it a
// new row ID, and the ID is part of its provenance source ID. Kept, it still
// resolves the npm packuments cached before setup and the signed tarball URLs
// that lockfiles recorded then, as setup keeps the signing key for them.
func releaseBuiltInSeed(tx *gorm.DB, explicit map[string]SeedSource) error {
	query := tx.Model(&db.UpstreamRecord{}).Where("adapter_type IN ?", supportedEcosystems)
	for ecosystemName, src := range explicit {
		if !src.Builtin {
			continue
		}
		names := make([]string, 0)
		for _, builtIn := range builtinDefaults(ecosystemName) {
			names = append(names, builtIn.Name)
		}
		if len(names) > 0 {
			query = query.Where("NOT (adapter_type = ? AND builtin = ? AND name IN ?)", ecosystemName, true, names)
		}
	}
	var released []uint
	if err := query.Pluck("id", &released).Error; err != nil {
		return fmt.Errorf("list built-in upstreams: %w", err)
	}
	if len(released) > 0 {
		if err := tx.Where("upstream_id IN ?", released).Delete(&db.UpstreamLatencyLog{}).Error; err != nil {
			return fmt.Errorf("clear built-in upstream history: %w", err)
		}
		if err := tx.Where("id IN ?", released).Delete(&db.UpstreamRecord{}).Error; err != nil {
			return fmt.Errorf("remove built-in upstreams: %w", err)
		}
	}
	if err := tx.Where("key IN ?", []string{SeedMarkerKey, ActiveEcosystemsKey, seedOriginKey, builtinRemovedKey}).Delete(&db.ControlPlaneState{}).Error; err != nil {
		return fmt.Errorf("clear built-in seed state: %w", err)
	}
	return nil
}

func indexSeedSources(sources []SeedSource) (map[string]SeedSource, error) {
	supported := make(map[string]bool, len(supportedEcosystems))
	for _, ecosystem := range supportedEcosystems {
		supported[ecosystem] = true
	}
	out := make(map[string]SeedSource, len(sources))
	for _, src := range sources {
		if !supported[src.Ecosystem] {
			return nil, fmt.Errorf("unsupported seed ecosystem %q", src.Ecosystem)
		}
		if _, exists := out[src.Ecosystem]; exists {
			return nil, fmt.Errorf("duplicate seed ecosystem %q", src.Ecosystem)
		}
		normalized := SeedSource{Ecosystem: src.Ecosystem, Upstreams: make([]config.UpstreamConfig, 0, len(src.Upstreams)), Builtin: src.Builtin}
		names := make(map[string]bool, len(src.Upstreams))
		for _, item := range src.Upstreams {
			item, err := normalizeSeedUpstream(src.Ecosystem, item)
			if err != nil {
				return nil, fmt.Errorf("invalid seed %s: %w", src.Ecosystem, err)
			}
			if names[item.Name] {
				return nil, fmt.Errorf("invalid seed %s: duplicate upstream name %q", src.Ecosystem, item.Name)
			}
			names[item.Name] = true
			normalized.Upstreams = append(normalized.Upstreams, item)
		}
		out[src.Ecosystem] = normalized
	}
	return out, nil
}

func normalizeSeedUpstream(ecosystemName string, item config.UpstreamConfig) (config.UpstreamConfig, error) {
	item.Name = strings.TrimSpace(item.Name)
	item.URL = strings.TrimSpace(item.URL)
	item.Proxy = strings.TrimSpace(item.Proxy)
	item.ProbeMode = strings.TrimSpace(item.ProbeMode)
	item.ProbeInterval = strings.TrimSpace(item.ProbeInterval)
	if item.Name == "" || len(item.Name) > 128 {
		return item, errors.New("name must be non-empty and at most 128 bytes")
	}
	if item.Priority <= 0 {
		return item, errors.New("priority must be positive")
	}
	if !validOriginURL(item.URL) {
		return item, errors.New("url must be an http or https URL with a host and no query or fragment")
	}
	if item.Proxy != "" && !validHTTPURL(item.Proxy) {
		return item, errors.New("proxy must be an http or https URL with a host")
	}
	if item.ProbeMode == "" {
		item.ProbeMode = "active"
	}
	if item.ProbeMode != "active" && item.ProbeMode != "passive" {
		return item, errors.New("probe_mode must be active or passive")
	}
	if item.ProbeInterval == "" {
		item.ProbeInterval = DefaultProbeInterval.String()
	}
	interval, err := time.ParseDuration(item.ProbeInterval)
	if err != nil || interval <= 0 {
		return item, errors.New("probe_interval must be a positive Go duration")
	}
	item.ProbeInterval = interval.String()
	if item.Repos, err = config.NormalizeUpstreamRepos(ecosystemName, item.Repos); err != nil {
		return item, err
	}
	forward, err := config.ResolveForwardCredentials(ecosystemName, item.URL, item.ForwardCredentials)
	if err != nil {
		return item, err
	}
	item.ForwardCredentials = &forward
	return item, nil
}

func validHTTPURL(value string) bool {
	parsed, err := url.ParseRequestURI(value)
	return err == nil && parsed.Host != "" && (parsed.Scheme == "http" || parsed.Scheme == "https")
}

func validOriginURL(value string) bool {
	parsed, err := url.Parse(value)
	return err == nil && parsed.IsAbs() && parsed.Opaque == "" && parsed.Host != "" &&
		(parsed.Scheme == "http" || parsed.Scheme == "https") &&
		parsed.RawQuery == "" && parsed.Fragment == ""
}

func canonicalActive(stored []string) ([]string, error) {
	wanted := make(map[string]bool, len(stored))
	supported := make(map[string]bool, len(supportedEcosystems))
	for _, ecosystem := range supportedEcosystems {
		supported[ecosystem] = true
	}
	for _, ecosystem := range stored {
		if !supported[ecosystem] {
			return nil, fmt.Errorf("unsupported active ecosystem %q", ecosystem)
		}
		if wanted[ecosystem] {
			return nil, fmt.Errorf("duplicate active ecosystem %q", ecosystem)
		}
		wanted[ecosystem] = true
	}
	active := make([]string, 0, len(wanted))
	for _, ecosystem := range supportedEcosystems {
		if wanted[ecosystem] {
			active = append(active, ecosystem)
		}
	}
	return active, nil
}

// serves reports whether a configured source makes its ecosystem active: it
// lists Upstreams, or asks for built-ins that the release has.
func (src SeedSource) serves() bool {
	return len(src.Upstreams) > 0 || src.Builtin && len(builtinDefaults(src.Ecosystem)) > 0
}

// importSeedSource inserts a configured source: its explicit rows as
// operator rows, then, with Builtin, the built-ins that are not taken.
func importSeedSource(tx *gorm.DB, src SeedSource) error {
	if err := insertMissingConfigRows(tx, src); err != nil {
		return err
	}
	if src.Builtin {
		_, err := insertBuiltinRows(tx, src.Ecosystem)
		return err
	}
	return nil
}

func insertMissingConfigRows(tx *gorm.DB, src SeedSource) error {
	for _, item := range src.Upstreams {
		var count int64
		if err := tx.Model(&db.UpstreamRecord{}).Where("adapter_type = ? AND name = ?", src.Ecosystem, item.Name).Count(&count).Error; err != nil {
			return err
		}
		if count != 0 {
			continue
		}
		record := db.UpstreamRecord{
			AdapterType:        src.Ecosystem,
			Name:               item.Name,
			URL:                item.URL,
			Proxy:              item.Proxy,
			Priority:           item.Priority,
			ProbeMode:          item.ProbeMode,
			ProbeInterval:      item.ProbeInterval,
			Via:                item.Via,
			Repos:              EncodeRepos(item.Repos),
			ForwardCredentials: item.ForwardCredentials != nil && *item.ForwardCredentials,
			Healthy:            true,
			SuccessRate:        1,
		}
		if err := tx.Create(&record).Error; err != nil {
			return fmt.Errorf("seed %s/%s: %w", src.Ecosystem, item.Name, err)
		}
	}
	return nil
}

// builtinRecord is a built-in Upstream as a managed row.
func builtinRecord(ecosystemName string, builtIn ecosystem.DefaultUpstream) db.UpstreamRecord {
	return db.UpstreamRecord{
		AdapterType:        ecosystemName,
		Name:               builtIn.Name,
		URL:                builtIn.URL,
		Priority:           builtIn.Priority,
		ProbeMode:          "active",
		ProbeInterval:      DefaultProbeInterval.String(),
		Repos:              EncodeRepos(builtIn.Repos),
		ForwardCredentials: builtIn.ForwardCredentials,
		Builtin:            true,
		Healthy:            true,
		SuccessRate:        1,
	}
}

// insertBuiltinRows adds the ecosystem's built-ins that are neither
// tombstoned nor named like an existing row, and returns how many it added.
// A row with a built-in's name is that built-in, or the Upstream an operator
// made of it by changing where it points; either way it stays as it is.
func insertBuiltinRows(tx *gorm.DB, ecosystemName string) (int, error) {
	removed, err := loadBuiltinTombstones(tx)
	if err != nil {
		return 0, err
	}
	inserted := 0
	for _, builtIn := range builtinDefaults(ecosystemName) {
		if removed[tombstone(ecosystemName, builtIn.Name)] {
			continue
		}
		var count int64
		if err := tx.Model(&db.UpstreamRecord{}).Where("adapter_type = ? AND name = ?", ecosystemName, builtIn.Name).Count(&count).Error; err != nil {
			return 0, err
		}
		if count != 0 {
			continue
		}
		record := builtinRecord(ecosystemName, builtIn)
		if err := tx.Create(&record).Error; err != nil {
			return 0, fmt.Errorf("seed built-in %s/%s: %w", ecosystemName, builtIn.Name, err)
		}
		inserted++
	}
	return inserted, nil
}

// reconcileBuiltinRows brings an ecosystem's managed rows in line with the
// running release: it updates where each points, adds built-ins this release
// introduced, and deletes built-ins it retired, after the inserts and never
// the ecosystem's last row, which is detached instead. Operator rows, and
// the proxy, via and probe settings of managed rows, are never touched. An
// ecosystem without managed rows is left alone.
func reconcileBuiltinRows(tx *gorm.DB, ecosystemName string) error {
	var managed []db.UpstreamRecord
	if err := tx.Where("adapter_type = ? AND builtin = ?", ecosystemName, true).Order("id").Find(&managed).Error; err != nil {
		return fmt.Errorf("load built-in %s upstreams: %w", ecosystemName, err)
	}
	if len(managed) == 0 {
		return nil
	}
	current := make(map[string]ecosystem.DefaultUpstream)
	for _, builtIn := range builtinDefaults(ecosystemName) {
		current[builtIn.Name] = builtIn
	}
	var retired []db.UpstreamRecord
	for _, row := range managed {
		builtIn, kept := current[row.Name]
		if !kept {
			retired = append(retired, row)
			continue
		}
		want := builtinRecord(ecosystemName, builtIn)
		if row.URL == want.URL && row.Priority == want.Priority && normalizedReposColumn(row.Repos) == want.Repos && row.ForwardCredentials == want.ForwardCredentials {
			continue
		}
		if err := tx.Model(&db.UpstreamRecord{}).Where("id = ?", row.ID).Updates(map[string]any{
			"url": want.URL, "priority": want.Priority, "repos": want.Repos, "forward_credentials": want.ForwardCredentials,
		}).Error; err != nil {
			return fmt.Errorf("update built-in %s/%s: %w", ecosystemName, row.Name, err)
		}
		zap.L().Info("built-in upstream follows this release",
			zap.String("ecosystem", ecosystemName), zap.String("upstream", row.Name), zap.String("url", safeURLOrigin(want.URL)))
	}
	inserted, err := insertBuiltinRows(tx, ecosystemName)
	if err != nil {
		return err
	}
	if inserted > 0 {
		zap.L().Info("this release added built-in upstreams", zap.String("ecosystem", ecosystemName), zap.Int("count", inserted))
	}
	for _, row := range retired {
		var count int64
		if err := tx.Model(&db.UpstreamRecord{}).Where("adapter_type = ?", ecosystemName).Count(&count).Error; err != nil {
			return err
		}
		if count <= 1 {
			if err := tx.Model(&db.UpstreamRecord{}).Where("id = ?", row.ID).Update("builtin", false).Error; err != nil {
				return fmt.Errorf("detach built-in %s/%s: %w", ecosystemName, row.Name, err)
			}
			zap.L().Warn("this release retired a built-in upstream; it is the ecosystem's last upstream, so it stays as an operator upstream",
				zap.String("ecosystem", ecosystemName), zap.String("upstream", row.Name))
			continue
		}
		if err := tx.Delete(&db.UpstreamRecord{}, row.ID).Error; err != nil {
			return fmt.Errorf("remove retired built-in %s/%s: %w", ecosystemName, row.Name, err)
		}
		zap.L().Info("this release retired a built-in upstream", zap.String("ecosystem", ecosystemName), zap.String("upstream", row.Name))
	}
	return nil
}

func tombstone(ecosystemName, name string) string {
	return ecosystemName + "/" + name
}

func loadBuiltinTombstones(tx *gorm.DB) (map[string]bool, error) {
	var state db.ControlPlaneState
	err := tx.First(&state, "key = ?", builtinRemovedKey).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return map[string]bool{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load removed built-in upstreams: %w", err)
	}
	var entries []string
	if err := json.Unmarshal([]byte(state.Value), &entries); err != nil {
		return nil, fmt.Errorf("decode removed built-in upstreams: %w", err)
	}
	removed := make(map[string]bool, len(entries))
	for _, entry := range entries {
		removed[entry] = true
	}
	return removed, nil
}

func saveBuiltinTombstones(tx *gorm.DB, removed map[string]bool) error {
	if len(removed) == 0 {
		return tx.Where("key = ?", builtinRemovedKey).Delete(&db.ControlPlaneState{}).Error
	}
	entries := make([]string, 0, len(removed))
	for entry := range removed {
		entries = append(entries, entry)
	}
	sort.Strings(entries)
	encoded, err := json.Marshal(entries)
	if err != nil {
		return err
	}
	return tx.Save(&db.ControlPlaneState{Key: builtinRemovedKey, Value: string(encoded)}).Error
}

func standardUpstreamNames() []string {
	definitions := ecosystem.StandardUpstreamDefinitions()
	names := make([]string, 0, len(definitions))
	for _, definition := range definitions {
		names = append(names, definition.Name)
	}
	return names
}
