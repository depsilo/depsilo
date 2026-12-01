package distribution_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"testing"

	"depsilo/internal/db"
	"depsilo/internal/distribution"
	"gorm.io/gorm"
)

func activateSet(t *testing.T, f *catalogFixture, set *distribution.Set) {
	t.Helper()
	activated, err := f.store.Activate(context.Background(), set.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !activated.Serving {
		t.Fatalf("activated set does not report serving: %+v", activated)
	}
}

func TestActivateServesWheelsWithMetadataAndRequiresPython(t *testing.T) {
	f := newCatalogFixture(t, distribution.Limits{})
	wheelData, wheel := wheelObject(t, "typing_extensions", "4.9.0", ">=3.8")
	plainData, plain := wheelObject(t, "idna", "3.6", "")
	sidecarData, sidecar := sidecarObject(wheel, ">=3.8")
	set := stageSet(t, f, "python", "v1", wheel, sidecar, plain)
	putContent(t, f, set, wheel, wheelData)
	putContent(t, f, set, sidecar, sidecarData)
	putContent(t, f, set, plain, plainData)
	if !f.store.ServingView().Empty() {
		t.Fatal("staged set is served before activation")
	}
	activateSet(t, f, set)

	view := f.store.ServingView()
	if got := view.Projects(); len(got) != 2 || got[0] != "idna" || got[1] != "typing-extensions" {
		t.Fatalf("served projects = %v", got)
	}
	files, ok := view.Project("typing.extensions")
	if !ok || len(files) != 1 {
		t.Fatalf("normalized project lookup: %+v %v", files, ok)
	}
	file := files[0]
	if file.Filename != wheel.Filename || file.RequiresPython != ">=3.8" || file.Metadata == nil || file.Metadata.SHA256 != sidecar.SHA256 || file.SetRevision != "v1" {
		t.Fatalf("served wheel attributes: %+v", file)
	}
	if idna, _ := view.Project("idna"); len(idna) != 1 || idna[0].RequiresPython != "" || idna[0].Metadata != nil {
		t.Fatalf("wheel without sidecar or Requires-Python: %+v", idna)
	}
	r, err := f.store.Open(context.Background(), *file.Metadata)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(r)
	_ = r.Close()
	if err != nil || !bytes.Equal(got, sidecarData) {
		t.Fatalf("sidecar bytes: %q %v", got, err)
	}
	if sets := f.store.ActiveSets(); len(sets) != 1 || sets[0].Files != 2 || len(sets[0].Projects) != 2 {
		t.Fatalf("active set summary: %+v", sets)
	}
}

func TestActivateRefusesSetsThatCannotBeServed(t *testing.T) {
	cases := map[string]func(t *testing.T) ([][]byte, []distribution.Object){
		"sidecar without wheel": func(t *testing.T) ([][]byte, []distribution.Object) {
			wheelData, wheel := wheelObject(t, "alpha", "1.0", "")
			_, other := wheelObject(t, "beta", "1.0", "")
			sidecarData, sidecar := sidecarObject(other, "")
			return [][]byte{wheelData, sidecarData}, []distribution.Object{wheel, sidecar}
		},
		"filename names another package": func(t *testing.T) ([][]byte, []distribution.Object) {
			data, wheel := wheelObject(t, "alpha", "1.0", "")
			wheel.Package = "beta"
			return [][]byte{data}, []distribution.Object{wheel}
		},
		"filename names another version": func(t *testing.T) ([][]byte, []distribution.Object) {
			data, wheel := wheelObject(t, "alpha", "1.0", "")
			wheel.Version = "2.0"
			return [][]byte{data}, []distribution.Object{wheel}
		},
		"not a zip archive": func(t *testing.T) ([][]byte, []distribution.Object) {
			data := []byte("content-only bytes that are no wheel")
			return [][]byte{data}, []distribution.Object{contentObject(data, "alpha")}
		},
	}
	for name, build := range cases {
		t.Run(name, func(t *testing.T) {
			f := newCatalogFixture(t, distribution.Limits{})
			data, objects := build(t)
			set := stageSet(t, f, "python", "v1", objects...)
			for i := range objects {
				putContent(t, f, set, objects[i], data[i])
			}
			if _, err := f.store.Activate(context.Background(), set.ID); !errors.Is(err, distribution.ErrUnservable) {
				t.Fatalf("activation error = %v, want ErrUnservable", err)
			}
			if !f.store.ServingView().Empty() || countRows(t, f, &db.DistributionActiveSet{}) != 0 || countRows(t, f, &db.DistributionSetFile{}) != 0 {
				t.Fatal("refused activation changed serving state")
			}
		})
	}
}

func TestActivateRefusesDifferentBytesUnderOneFilenameAcrossSets(t *testing.T) {
	f := newCatalogFixture(t, distribution.Limits{})
	firstData, first := wheelObject(t, "shared", "1.0", "")
	otherData, other := wheelObject(t, "shared", "1.0", ">=3.10")
	if first.Filename != other.Filename || first.SHA256 == other.SHA256 {
		t.Fatal("fixture must reuse one filename with different bytes")
	}
	web := stageSet(t, f, "web", "v1", first)
	ml := stageSet(t, f, "ml", "v1", other)
	again := stageSet(t, f, "tools", "v1", first)
	putContent(t, f, web, first, firstData)
	putContent(t, f, ml, other, otherData)
	activateSet(t, f, web)

	_, err := f.store.Activate(context.Background(), ml.ID)
	var conflict *distribution.ServingConflictError
	if !errors.As(err, &conflict) || conflict.Filename != first.Filename || conflict.SetName != "web" {
		t.Fatalf("conflicting activation error = %v", err)
	}
	if sets := f.store.ActiveSets(); len(sets) != 1 || sets[0].Name != "web" {
		t.Fatalf("conflict changed active sets: %+v", sets)
	}
	// The same bytes under the same filename are shared content, listed once.
	activateSet(t, f, again)
	if files, _ := f.store.ServingView().Project("shared"); len(files) != 1 {
		t.Fatalf("shared file listed %d times", len(files))
	}
	if _, ok := f.store.ServingView().File(again.ID, first.SHA256); !ok {
		t.Fatal("a second set's URL for shared content does not resolve")
	}
}

func TestActivateSwitchesRevisionAndDeactivateStopsServing(t *testing.T) {
	f := newCatalogFixture(t, distribution.Limits{})
	v1Data, v1Wheel := wheelObject(t, "app", "1.0", "")
	v2Data, v2Wheel := wheelObject(t, "app", "2.0", "")
	v1 := stageSet(t, f, "python", "v1", v1Wheel)
	v2 := stageSet(t, f, "python", "v2", v2Wheel)
	putContent(t, f, v1, v1Wheel, v1Data)
	putContent(t, f, v2, v2Wheel, v2Data)
	activateSet(t, f, v1)
	before := f.store.ServingView()
	activateSet(t, f, v2)

	if _, ok := f.store.ServingView().File(v1.ID, v1Wheel.SHA256); ok {
		t.Fatal("previous revision still served after switching")
	}
	if files, _ := f.store.ServingView().Project("app"); len(files) != 1 || files[0].Version != "2.0" {
		t.Fatalf("switched revision files: %+v", files)
	}
	if _, ok := before.File(v1.ID, v1Wheel.SHA256); !ok {
		t.Fatal("a view taken before the switch changed under its reader")
	}
	if old, err := f.store.Get(context.Background(), v1.ID); err != nil || old.Serving {
		t.Fatalf("replaced revision: %+v %v", old, err)
	}
	// Rolling back reuses the rows derived on the first activation.
	activateSet(t, f, v1)
	if countRows(t, f, &db.DistributionSetFile{}) != 2 {
		t.Fatal("re-activation derived duplicate serving rows")
	}

	if err := f.store.Deactivate(context.Background(), "python"); err != nil {
		t.Fatal(err)
	}
	if !f.store.ServingView().Empty() {
		t.Fatal("deactivated set is still served")
	}
	if err := f.store.Deactivate(context.Background(), "python"); !errors.Is(err, distribution.ErrNotFound) {
		t.Fatalf("second deactivation = %v, want ErrNotFound", err)
	}
	if err := f.store.Deactivate(context.Background(), "../python"); !errors.Is(err, distribution.ErrInvalid) {
		t.Fatalf("invalid name = %v, want ErrInvalid", err)
	}
	if err := f.store.Delete(context.Background(), v1.ID); err != nil {
		t.Fatal(err)
	}
	if countRows(t, f, &db.DistributionSetFile{}) != 1 {
		t.Fatal("deleting a set kept its serving rows")
	}
}

// The conflict check reads before activation writes, so a commit by another
// connection in between fails the deferred transaction with SQLITE_BUSY,
// which busy_timeout cannot wait out. Activation reruns it.
func TestActivateRerunsAfterAStaleSnapshot(t *testing.T) {
	f := newCatalogFixture(t, distribution.Limits{})
	data, wheel := wheelObject(t, "app", "1.0", "")
	set := stageSet(t, f, "python", "v1", wheel)
	putContent(t, f, set, wheel, data)
	writer, err := db.Open("sqlite", f.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := writer.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := f.db.Exec("CREATE TABLE competing_writes (value INTEGER)").Error; err != nil {
		t.Fatal(err)
	}
	competing := 0
	if err := f.db.Callback().Create().Before("gorm:create").Register("test:competing_create", func(tx *gorm.DB) {
		if competing > 0 {
			return
		}
		competing++
		if err := writer.Exec("INSERT INTO competing_writes VALUES (1)").Error; err != nil {
			tx.AddError(err)
		}
	}); err != nil {
		t.Fatal(err)
	}
	activateSet(t, f, set)
	if competing != 1 || countRows(t, f, &db.DistributionSetFile{}) != 1 {
		t.Fatalf("competing commits = %d, serving rows = %d", competing, countRows(t, f, &db.DistributionSetFile{}))
	}
}
