package cache

import (
	"context"
	"io"
	"testing"

	"depsilo/internal/cascade"
)

// A purge reports the keys it removed; marking them makes the next fill ask
// the cascade parent to revalidate, once.
func TestPurgedKeysAskTheCascadeParentToRevalidateTheirNextFill(t *testing.T) {
	m := freshTestManager(t)
	const key = "pypi/files/requests-2.32.3-py3-none-any.whl"
	_ = getBytes(t, m, key, constantFetch("old"))
	waitForNoInflight(t, m)

	result, err := m.InvalidatePackage(context.Background(), "pypi", "requests")
	if err != nil || result.Entries != 1 || len(result.Keys) != 1 || result.Keys[0] != key {
		t.Fatalf("purge = %+v, %v", result, err)
	}
	m.MarkRevalidateParents(result.Keys)

	var asked []bool
	fetch := func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		asked = append(asked, cascade.RevalidateFrom(ctx))
		return constantFetch("new")(ctx)
	}
	if got := getBytes(t, m, key, fetch); string(got) != "new" {
		t.Fatalf("refill = %q", got)
	}
	waitForNoInflight(t, m)
	if _, err := m.InvalidatePackage(context.Background(), "pypi", "requests"); err != nil {
		t.Fatal(err)
	}
	_ = getBytes(t, m, key, fetch)
	if len(asked) != 2 || !asked[0] || asked[1] {
		t.Fatalf("revalidation requests = %v, want only the first refill after the mark", asked)
	}
}
