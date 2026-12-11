package upstream

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
	"gorm.io/gorm"

	"depsilo/internal/config"
	dbmodel "depsilo/internal/db"
	"depsilo/internal/ecosystem"
)

// withBuiltinDefaults makes the running release's built-ins defaults for the
// rest of the test.
func withBuiltinDefaults(t *testing.T, defaults map[string][]ecosystem.DefaultUpstream) {
	t.Helper()
	previous := builtinDefaults
	builtinDefaults = func(name string) []ecosystem.DefaultUpstream {
		return append([]ecosystem.DefaultUpstream(nil), defaults[name]...)
	}
	t.Cleanup(func() { builtinDefaults = previous })
}

func rows(t *testing.T, database *gorm.DB, ecosystemName string) map[string]dbmodel.UpstreamRecord {
	t.Helper()
	var records []dbmodel.UpstreamRecord
	if err := database.Where("adapter_type = ?", ecosystemName).Find(&records).Error; err != nil {
		t.Fatal(err)
	}
	out := make(map[string]dbmodel.UpstreamRecord, len(records))
	for _, record := range records {
		out[record.Name] = record
	}
	return out
}

func TestBuiltinUpstreamsSeedManagedRowsBesideExplicitOnes(t *testing.T) {
	withBuiltinDefaults(t, map[string][]ecosystem.DefaultUpstream{"pypi": {
		{Name: "tuna", URL: "https://tuna.example", Priority: 10},
		{Name: "official", URL: "https://pypi.example", Priority: 10, Official: true},
	}})
	database := bootstrapDB(t)
	got, err := ReconcileBootstrap(database, []SeedSource{{
		Ecosystem: "pypi", Builtin: true,
		Upstreams: []config.UpstreamConfig{{Name: "campus", URL: "https://campus.example", Priority: 5}},
	}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got.ActiveEcosystems, []string{"pypi"}) {
		t.Fatalf("active = %v", got.ActiveEcosystems)
	}
	stored := rows(t, database, "pypi")
	if len(stored) != 3 || !stored["tuna"].Builtin || !stored["official"].Builtin || stored["campus"].Builtin {
		t.Fatalf("rows = %+v, want two managed built-ins and one operator row", stored)
	}
	if stored["tuna"].Priority != 10 || stored["tuna"].ProbeMode != "active" {
		t.Fatalf("built-in row = %+v", stored["tuna"])
	}

	// Every later start reconciles the managed rows, and a built-in that an
	// operator changed keeps its name: neither is worth a warning.
	if err := database.Model(&dbmodel.UpstreamRecord{}).Where("id = ?", stored["official"].ID).Updates(map[string]any{"builtin": false, "url": "https://pypi.campus.example"}).Error; err != nil {
		t.Fatal(err)
	}
	core, logs := observer.New(zap.WarnLevel)
	defer zap.ReplaceGlobals(zap.New(core))()
	if _, err := ReconcileBootstrap(database, []SeedSource{{Ecosystem: "pypi", Builtin: true}}, nil); err != nil {
		t.Fatal(err)
	}
	if entries := logs.All(); len(entries) != 0 {
		t.Fatalf("a restart logged warnings: %+v", entries)
	}
	if restarted := rows(t, database, "pypi"); len(restarted) != 3 || restarted["official"].URL != "https://pypi.campus.example" {
		t.Fatalf("rows after restart = %+v, want the changed built-in kept as the operator left it", restarted)
	}
}

func TestBuiltinOnlySourceWithoutBuiltinsServesNothing(t *testing.T) {
	withBuiltinDefaults(t, map[string][]ecosystem.DefaultUpstream{})
	database := bootstrapDB(t)
	got, err := ReconcileBootstrap(database, []SeedSource{{Ecosystem: "helm", Builtin: true}}, nil)
	if err != nil || len(got.ActiveEcosystems) != 0 {
		t.Fatalf("active = %v, %v; want none", got.ActiveEcosystems, err)
	}
}

func TestManagedRowsFollowTheRunningRelease(t *testing.T) {
	withBuiltinDefaults(t, map[string][]ecosystem.DefaultUpstream{
		"apt": {
			{Name: "mirror", URL: "https://mirror.example", Priority: 10},
			{Name: "retired", URL: "https://retired.example", Priority: 10},
			{Name: "debian", URL: "https://deb.example", Priority: 10, Repos: []string{"debian"}},
		},
		"npm": {{Name: "only", URL: "https://only.example", Priority: 10}},
	})
	database := bootstrapDB(t)
	sources := []SeedSource{
		{Ecosystem: "apt", Builtin: true, Upstreams: []config.UpstreamConfig{{Name: "campus", URL: "https://campus.example", Priority: 1}}},
		{Ecosystem: "npm", Builtin: true},
	}
	if _, err := ReconcileBootstrap(database, sources, nil); err != nil {
		t.Fatal(err)
	}
	// The operator routes the mirror through a proxy, which keeps it managed.
	if err := database.Model(&dbmodel.UpstreamRecord{}).Where("adapter_type = ? AND name = ?", "apt", "mirror").
		Updates(map[string]any{"proxy": "http://proxy.example:3128", "via": "parent"}).Error; err != nil {
		t.Fatal(err)
	}
	before := rows(t, database, "apt")

	// The next release moves the mirror, scopes debian wider, retires one
	// built-in, adds another, and retires npm's only built-in.
	withBuiltinDefaults(t, map[string][]ecosystem.DefaultUpstream{
		"apt": {
			{Name: "mirror", URL: "https://mirror.example/new", Priority: 10},
			{Name: "debian", URL: "https://deb.example", Priority: 10, Repos: []string{"debian", "debian-security"}},
			{Name: "ubuntu", URL: "https://ubuntu.example", Priority: 10, Repos: []string{"ubuntu"}},
		},
		"npm": {{Name: "replacement", URL: "https://replacement.example", Priority: 10}},
	})
	if _, err := ReconcileBootstrap(database, sources, nil); err != nil {
		t.Fatal(err)
	}
	after := rows(t, database, "apt")
	if _, ok := after["retired"]; ok {
		t.Fatal("a retired built-in was kept")
	}
	if got := after["mirror"]; got.URL != "https://mirror.example/new" || got.Proxy != "http://proxy.example:3128" || got.Via != "parent" || !got.Builtin {
		t.Fatalf("mirror = %+v, want the new URL with the operator's proxy and via kept", got)
	}
	if got := after["debian"]; got.Repos != `["debian","debian-security"]` {
		t.Fatalf("debian repos = %q", got.Repos)
	}
	if got := after["ubuntu"]; !got.Builtin || got.Repos != `["ubuntu"]` {
		t.Fatalf("new built-in = %+v", got)
	}
	if !reflect.DeepEqual(after["campus"], before["campus"]) {
		t.Fatalf("an operator row changed:\nbefore %+v\nafter  %+v", before["campus"], after["campus"])
	}
	// npm's retired built-in was deleted after its replacement was added.
	npm := rows(t, database, "npm")
	if len(npm) != 1 || !npm["replacement"].Builtin {
		t.Fatalf("npm rows = %+v, want only the replacement", npm)
	}

	// A release that retires the last row keeps it as an operator row.
	withBuiltinDefaults(t, map[string][]ecosystem.DefaultUpstream{"apt": currentAPTBuiltins(after)})
	if _, err := ReconcileBootstrap(database, sources, nil); err != nil {
		t.Fatal(err)
	}
	if npm := rows(t, database, "npm"); len(npm) != 1 || npm["replacement"].Builtin {
		t.Fatalf("npm rows = %+v, want the last row detached and kept", npm)
	}
}

// currentAPTBuiltins keeps apt's built-ins as the previous release left them.
func currentAPTBuiltins(current map[string]dbmodel.UpstreamRecord) []ecosystem.DefaultUpstream {
	return []ecosystem.DefaultUpstream{
		{Name: "mirror", URL: current["mirror"].URL, Priority: 10},
		{Name: "debian", URL: "https://deb.example", Priority: 10, Repos: []string{"debian", "debian-security"}},
		{Name: "ubuntu", URL: "https://ubuntu.example", Priority: 10, Repos: []string{"ubuntu"}},
	}
}

func TestDeletedBuiltinsStayRemovedUntilRestored(t *testing.T) {
	withBuiltinDefaults(t, map[string][]ecosystem.DefaultUpstream{"pypi": {
		{Name: "tuna", URL: "https://tuna.example", Priority: 10},
		{Name: "official", URL: "https://pypi.example", Priority: 10},
	}})
	database := bootstrapDB(t)
	sources := []SeedSource{{Ecosystem: "pypi", Builtin: true}}
	if _, err := ReconcileBootstrap(database, sources, nil); err != nil {
		t.Fatal(err)
	}
	registry, err := NewRegistry(database, []string{"pypi"})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	tuna := rows(t, database, "pypi")["tuna"]
	if _, err := registry.Delete(ctx, tuna.ID); err != nil {
		t.Fatal(err)
	}
	var state dbmodel.ControlPlaneState
	if err := database.First(&state, "key = ?", builtinRemovedKey).Error; err != nil || state.Value != `["pypi/tuna"]` {
		t.Fatalf("tombstone = %q, %v", state.Value, err)
	}
	if _, err := ReconcileBootstrap(database, sources, nil); err != nil {
		t.Fatal(err)
	}
	if _, ok := rows(t, database, "pypi")["tuna"]; ok {
		t.Fatal("a restart re-added a deleted built-in")
	}

	// An operator row took the name meanwhile; restore skips it.
	if _, err := registry.Create(ctx, MutationInput{AdapterType: "pypi", Name: "tuna", URL: "https://own.example", Priority: 1, ProbeMode: "passive", ProbeInterval: "30m"}); err != nil {
		t.Fatal(err)
	}
	if err := database.Where("adapter_type = ? AND name = ?", "pypi", "official").Delete(&dbmodel.UpstreamRecord{}).Error; err != nil {
		t.Fatal(err)
	}
	restored, err := registry.RestoreBuiltin(ctx, "pypi")
	if err != nil {
		t.Fatal(err)
	}
	stored := rows(t, database, "pypi")
	if len(restored) != 2 || !stored["official"].Builtin || stored["tuna"].Builtin || stored["tuna"].URL != "https://own.example" {
		t.Fatalf("after restore rows = %+v (returned %d)", stored, len(restored))
	}
	if err := database.First(&state, "key = ?", builtinRemovedKey).Error; !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("restore kept the tombstones: %q, %v", state.Value, err)
	}

	if _, err := registry.RestoreBuiltin(ctx, "npm"); !errors.Is(err, ErrEcosystemNotActive) {
		t.Fatalf("restore of an inactive ecosystem = %v", err)
	}
}

// Renaming a built-in, or deleting the row that holds a built-in's name
// after an edit detached it, removes that built-in as deleting it does: no
// start adds it again, under its old name, until the built-ins are restored.
// Before, the next start re-added the mirror the operator had replaced, and
// as a built-in it led its group again.
func TestRenamedOrDetachedBuiltinsStayRemovedUntilRestored(t *testing.T) {
	withBuiltinDefaults(t, map[string][]ecosystem.DefaultUpstream{"pypi": {
		{Name: "tuna", URL: "https://tuna.example", Priority: 10},
		{Name: "aliyun", URL: "https://aliyun.example", Priority: 10},
		{Name: "official", URL: "https://pypi.example", Priority: 10, Official: true},
	}})
	database := bootstrapDB(t)
	sources := []SeedSource{{Ecosystem: "pypi", Builtin: true}}
	if _, err := ReconcileBootstrap(database, sources, nil); err != nil {
		t.Fatal(err)
	}
	registry, err := NewRegistry(database, []string{"pypi"})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	stored := rows(t, database, "pypi")
	edit := func(name, url string) MutationInput {
		return MutationInput{AdapterType: "pypi", Name: name, URL: url, Priority: 10, ProbeMode: "active", ProbeInterval: "1h"}
	}

	// The operator replaces the tuna mirror by editing its row.
	if _, err := registry.Update(ctx, stored["tuna"].ID, edit("corp", "https://corp.example")); err != nil {
		t.Fatal(err)
	}
	// The aliyun mirror is detached by pointing it elsewhere, keeping its
	// name, and then deleted.
	if detached, err := registry.Update(ctx, stored["aliyun"].ID, edit("aliyun", "https://elsewhere.example")); err != nil || detached.Builtin {
		t.Fatalf("detach = %+v, %v", detached, err)
	}
	if _, err := registry.Delete(ctx, stored["aliyun"].ID); err != nil {
		t.Fatal(err)
	}
	if _, err := ReconcileBootstrap(database, sources, nil); err != nil {
		t.Fatal(err)
	}
	after := rows(t, database, "pypi")
	if _, ok := after["tuna"]; ok {
		t.Fatalf("a restart re-added the renamed built-in: %+v", after)
	}
	if _, ok := after["aliyun"]; ok {
		t.Fatalf("a restart re-added the detached built-in the operator deleted: %+v", after)
	}
	if len(after) != 2 || after["corp"].Builtin || !after["official"].Builtin {
		t.Fatalf("rows after restart = %+v, want corp and the official built-in", after)
	}
	var state dbmodel.ControlPlaneState
	if err := database.First(&state, "key = ?", builtinRemovedKey).Error; err != nil || state.Value != `["pypi/aliyun","pypi/tuna"]` {
		t.Fatalf("tombstones = %q, %v", state.Value, err)
	}

	// Restore brings both back and keeps the operator's row.
	if _, err := registry.RestoreBuiltin(ctx, "pypi"); err != nil {
		t.Fatal(err)
	}
	restored := rows(t, database, "pypi")
	if len(restored) != 4 || !restored["tuna"].Builtin || !restored["aliyun"].Builtin || restored["corp"].Builtin || restored["corp"].URL != "https://corp.example" {
		t.Fatalf("rows after restore = %+v", restored)
	}

	// A detached built-in deleted after a restore stays removed as well.
	if _, err := registry.Update(ctx, restored["official"].ID, edit("official", "https://pypi.campus.example")); err != nil {
		t.Fatal(err)
	}
	if _, err := registry.RestoreBuiltin(ctx, "pypi"); err != nil {
		t.Fatal(err)
	}
	if _, err := registry.Delete(ctx, restored["official"].ID); err != nil {
		t.Fatal(err)
	}
	if _, err := ReconcileBootstrap(database, sources, nil); err != nil {
		t.Fatal(err)
	}
	if _, ok := rows(t, database, "pypi")["official"]; ok {
		t.Fatal("a restart re-added a detached built-in deleted after a restore")
	}

	// Renaming an Upstream that never held a built-in's name records nothing.
	if _, err := registry.Update(ctx, restored["corp"].ID, edit("campus", "https://corp.example")); err != nil {
		t.Fatal(err)
	}
	if err := database.First(&state, "key = ?", builtinRemovedKey).Error; err != nil || state.Value != `["pypi/official"]` {
		t.Fatalf("tombstones after renaming an operator row = %q, %v", state.Value, err)
	}
}

func TestRestoreBuiltinRefusesAnEcosystemWithoutBuiltins(t *testing.T) {
	withBuiltinDefaults(t, map[string][]ecosystem.DefaultUpstream{})
	_, registry := registryFixture(t, "helm", 1)
	if _, err := registry.RestoreBuiltin(context.Background(), "helm"); !errors.Is(err, ErrInvalidUpstream) {
		t.Fatalf("restore without built-ins = %v, want ErrInvalidUpstream", err)
	}
}

func TestEditingWhereABuiltinPointsDetachesIt(t *testing.T) {
	withBuiltinDefaults(t, map[string][]ecosystem.DefaultUpstream{"huggingface": {
		{Name: "hf-mirror", URL: "https://hf-mirror.example", Priority: 10},
		{Name: "official", URL: "https://huggingface.co", Priority: 10, ForwardCredentials: true},
	}})
	database := bootstrapDB(t)
	if _, err := ReconcileBootstrap(database, []SeedSource{{Ecosystem: "huggingface", Builtin: true}}, nil); err != nil {
		t.Fatal(err)
	}
	registry, err := NewRegistry(database, []string{"huggingface"})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	mirror := rows(t, database, "huggingface")["hf-mirror"]
	input := MutationInput{AdapterType: "huggingface", Name: "hf-mirror", URL: mirror.URL, Priority: 10, ProbeMode: "active", ProbeInterval: "1h", Proxy: "http://proxy.example:3128"}
	updated, err := registry.Update(ctx, mirror.ID, input)
	if err != nil {
		t.Fatal(err)
	}
	if !updated.Builtin {
		t.Fatal("a proxy and probe edit detached the built-in")
	}
	for name, change := range map[string]func(*MutationInput){
		"url":                 func(in *MutationInput) { in.URL = "https://other-mirror.example" },
		"priority":            func(in *MutationInput) { in.Priority = 5 },
		"forward_credentials": func(in *MutationInput) { yes := true; in.ForwardCredentials = &yes },
	} {
		t.Run(name, func(t *testing.T) {
			if err := database.Model(&dbmodel.UpstreamRecord{}).Where("id = ?", mirror.ID).Updates(map[string]any{"builtin": true, "url": mirror.URL, "priority": 10, "forward_credentials": false}).Error; err != nil {
				t.Fatal(err)
			}
			edited := input
			change(&edited)
			updated, err := registry.Update(ctx, mirror.ID, edited)
			if err != nil {
				t.Fatal(err)
			}
			if updated.Builtin {
				t.Fatalf("a %s edit kept the row managed", name)
			}
		})
	}
	official := rows(t, database, "huggingface")["official"]
	if !official.ForwardCredentials {
		t.Fatal("the official built-in does not receive client credentials")
	}
	got, err := registry.Get(official.ID)
	if err != nil || !got.ForwardCredentials || !got.Builtin {
		t.Fatalf("runtime official = %+v, %v", got, err)
	}
}

func TestSeedAndMutationValidateScopesAndCredentialTrust(t *testing.T) {
	database := bootstrapDB(t)
	yes := true
	for _, test := range []struct {
		name   string
		source SeedSource
		want   string
	}{
		{"repos outside APT", SeedSource{Ecosystem: "pypi", Upstreams: []config.UpstreamConfig{{Name: "m", URL: "https://m.example", Priority: 1, Repos: []string{"debian"}}}}, "repos is accepted only on APT"},
		{"credentials outside Hugging Face", SeedSource{Ecosystem: "npm", Upstreams: []config.UpstreamConfig{{Name: "m", URL: "https://m.example", Priority: 1, ForwardCredentials: &yes}}}, "forward_credentials is accepted only on Hugging Face"},
		{"credentials over http", SeedSource{Ecosystem: "huggingface", Upstreams: []config.UpstreamConfig{{Name: "m", URL: "http://hf.example", Priority: 1, ForwardCredentials: &yes}}}, "needs an https URL"},
	} {
		if _, err := ReconcileBootstrap(database, []SeedSource{test.source}, nil); err == nil || !strings.Contains(err.Error(), test.want) {
			t.Errorf("%s: bootstrap error = %v, want %q", test.name, err, test.want)
		}
	}

	if _, err := ReconcileBootstrap(database, []SeedSource{{Ecosystem: "huggingface", Upstreams: []config.UpstreamConfig{
		{Name: "hub", URL: "https://huggingface.co", Priority: 1},
		{Name: "mirror", URL: "https://hf-mirror.example", Priority: 1},
	}}}, nil); err != nil {
		t.Fatal(err)
	}
	stored := rows(t, database, "huggingface")
	if !stored["hub"].ForwardCredentials || stored["mirror"].ForwardCredentials {
		t.Fatalf("derived forward_credentials: hub %v, mirror %v", stored["hub"].ForwardCredentials, stored["mirror"].ForwardCredentials)
	}

	registry, err := NewRegistry(database, []string{"huggingface"})
	if err != nil {
		t.Fatal(err)
	}
	for _, input := range []MutationInput{
		{AdapterType: "huggingface", Name: "plain", URL: "http://hf.internal.example", Priority: 1, ProbeMode: "active", ProbeInterval: "30m", ForwardCredentials: &yes},
		{AdapterType: "huggingface", Name: "scoped", URL: "https://hf.example", Priority: 1, ProbeMode: "active", ProbeInterval: "30m", Repos: []string{"debian"}},
	} {
		if _, err := registry.Create(context.Background(), input); !errors.Is(err, ErrInvalidUpstream) {
			t.Errorf("Create(%s) = %v, want ErrInvalidUpstream", input.Name, err)
		}
	}
	created, err := registry.Create(context.Background(), MutationInput{AdapterType: "huggingface", Name: "loopback", URL: "http://127.0.0.1:8080", Priority: 1, ProbeMode: "active", ProbeInterval: "30m", ForwardCredentials: &yes})
	if err != nil || !created.ForwardCredentials {
		t.Fatalf("loopback http with forward_credentials = %+v, %v", created, err)
	}
}

// provenanceSources returns each Upstream's provenance source ID, which npm
// packuments and signed tarball URLs are bound to.
func provenanceSources(t *testing.T, database *gorm.DB, ecosystemName string) map[string]string {
	t.Helper()
	var records []dbmodel.UpstreamRecord
	if err := database.Where("adapter_type = ?", ecosystemName).Order("priority, id").Find(&records).Error; err != nil {
		t.Fatal(err)
	}
	pool, err := NewPoolFromRecords(records)
	if err != nil {
		t.Fatal(err)
	}
	out := make(map[string]string)
	for _, member := range pool.Snapshot() {
		out[member.Name] = member.ProvenanceSourceID()
	}
	return out
}

// Setup that keeps an ecosystem's built-ins keeps their rows: importing them
// again would give them new row IDs, and with them new provenance source IDs,
// so the npm packuments cached and the tarball URLs that lockfiles recorded
// before setup would no longer resolve. Built-ins the config does not keep
// still go, and so does every row of an ecosystem it does not serve.
func TestSetupKeepsTheBuiltinsItKeepsWithTheirIdentity(t *testing.T) {
	withBuiltinDefaults(t, map[string][]ecosystem.DefaultUpstream{
		"npm": {
			{Name: "npmmirror", URL: "https://npm.mirror.example", Priority: 10},
			{Name: "official", URL: "https://npm.example", Priority: 10, Official: true},
		},
		"pypi":  {{Name: "tuna", URL: "https://tuna.example", Priority: 10}},
		"cargo": {{Name: "crates-io", URL: "https://index.crates.example", Priority: 10}},
	})
	database := bootstrapDB(t)
	preSetup := []SeedSource{{Ecosystem: "npm", Builtin: true}, {Ecosystem: "pypi", Builtin: true}, {Ecosystem: "cargo", Builtin: true}}
	if _, err := ReconcileBootstrap(database, nil, preSetup); err != nil {
		t.Fatal(err)
	}
	npmBefore := provenanceSources(t, database, "npm")
	tunaID := rows(t, database, "pypi")["tuna"].ID
	if err := database.Create(&dbmodel.UpstreamLatencyLog{UpstreamID: rows(t, database, "npm")["official"].ID, LatencyMs: 12}).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Create(&dbmodel.UpstreamLatencyLog{UpstreamID: tunaID, LatencyMs: 34}).Error; err != nil {
		t.Fatal(err)
	}

	// The wizard keeps npm's built-ins beside an Upstream of its own,
	// replaces PyPI's with its own, and does not serve Cargo.
	setup := []SeedSource{
		{Ecosystem: "npm", Builtin: true, Upstreams: []config.UpstreamConfig{{Name: "corp", URL: "https://npm.corp.example", Priority: 5}}},
		source("pypi", config.UpstreamConfig{Name: "campus", URL: "https://pypi.campus.example", Priority: 1}),
	}
	for range 2 { // and a later restart changes nothing
		got, err := ReconcileBootstrap(database, setup, nil)
		if err != nil {
			t.Fatal(err)
		}
		if want := []string{"pypi", "npm"}; !reflect.DeepEqual(got.ActiveEcosystems, want) {
			t.Fatalf("active = %v, want %v", got.ActiveEcosystems, want)
		}
	}

	npmAfter := provenanceSources(t, database, "npm")
	for _, name := range []string{"npmmirror", "official"} {
		if npmAfter[name] == "" || npmAfter[name] != npmBefore[name] {
			t.Fatalf("built-in npm/%s source %q after setup, %q before; want it kept", name, npmAfter[name], npmBefore[name])
		}
	}
	stored := rows(t, database, "npm")
	if len(stored) != 3 || !stored["npmmirror"].Builtin || !stored["official"].Builtin || stored["corp"].Builtin {
		t.Fatalf("npm rows after setup = %+v, want the two built-ins and the operator row", stored)
	}
	if pypi := rows(t, database, "pypi"); len(pypi) != 1 || pypi["campus"].ID == 0 {
		t.Fatalf("pypi rows after setup = %+v, want only the configured Upstream", pypi)
	}
	if cargo := rows(t, database, "cargo"); len(cargo) != 0 {
		t.Fatalf("cargo rows after setup = %+v, want none", cargo)
	}
	var kept, released int64
	database.Model(&dbmodel.UpstreamLatencyLog{}).Where("upstream_id = ?", stored["official"].ID).Count(&kept)
	database.Model(&dbmodel.UpstreamLatencyLog{}).Where("upstream_id = ?", tunaID).Count(&released)
	if kept != 1 || released != 0 {
		t.Fatalf("latency history: kept built-in %d rows, released built-in %d rows; want 1 and 0", kept, released)
	}
}

func TestSetupReplacesThePreSetupBuiltinsAndTheirTombstones(t *testing.T) {
	withBuiltinDefaults(t, map[string][]ecosystem.DefaultUpstream{"pypi": {
		{Name: "tuna", URL: "https://tuna.example", Priority: 10},
		{Name: "official", URL: "https://pypi.example", Priority: 10},
	}})
	database := bootstrapDB(t)
	preSetup := []SeedSource{{Ecosystem: "pypi", Builtin: true}}
	if _, err := ReconcileBootstrap(database, nil, preSetup); err != nil {
		t.Fatal(err)
	}
	if stored := rows(t, database, "pypi"); len(stored) != 2 || !stored["tuna"].Builtin {
		t.Fatalf("pre-setup rows = %+v", stored)
	}
	if err := database.Save(&dbmodel.ControlPlaneState{Key: builtinRemovedKey, Value: `["pypi/official"]`}).Error; err != nil {
		t.Fatal(err)
	}
	got, err := ReconcileBootstrap(database, []SeedSource{{Ecosystem: "pypi", Builtin: true}}, nil)
	if err != nil || !reflect.DeepEqual(got.ActiveEcosystems, []string{"pypi"}) {
		t.Fatalf("after setup active = %v, %v", got.ActiveEcosystems, err)
	}
	if stored := rows(t, database, "pypi"); len(stored) != 2 || !stored["official"].Builtin {
		t.Fatalf("after setup rows = %+v, want both built-ins again", stored)
	}
}
