package config

import "testing"

func TestEffectiveCacheBytes(t *testing.T) {
	const gib = int64(1) << 30
	for _, test := range []struct {
		name          string
		storage       string
		maxSizeGB     int
		free, cached  int64
		freeKnown     bool
		want          int64
		wantAutomatic bool
	}{
		{name: "fixed size wins", storage: "local", maxSizeGB: 7, free: 900 * gib, freeKnown: true, want: 7 * gib},
		{name: "half of free plus cached", storage: "local", free: 300 * gib, cached: 100 * gib, freeKnown: true, want: 200 * gib, wantAutomatic: true},
		{name: "ten GiB floor", storage: "local", free: 15 * gib, freeKnown: true, want: 10 * gib, wantAutomatic: true},
		{name: "floor capped at 80 percent", storage: "local", free: 5 * gib, freeKnown: true, want: 4 * gib, wantAutomatic: true},
		{name: "one TiB ceiling", storage: "local", free: 10000 * gib, freeKnown: true, want: 1024 * gib, wantAutomatic: true},
		{name: "s3", storage: "s3", freeKnown: false, want: 100 * gib, wantAutomatic: true},
		{name: "unknown free space", storage: "local", freeKnown: false, want: 20 * gib, wantAutomatic: true},
		// A full disk keeps a positive size, which cache retention needs:
		// the cache then stores next to nothing instead of stopping startup.
		{name: "full disk and empty cache", storage: "local", free: 0, cached: 0, freeKnown: true, want: 1, wantAutomatic: true},
		{name: "full disk and one cached byte", storage: "local", free: 0, cached: 1, freeKnown: true, want: 1, wantAutomatic: true},
		{name: "full disk reported negative", storage: "local", free: -1, freeKnown: true, want: 1, wantAutomatic: true},
		{name: "a few free bytes", storage: "local", free: 100, freeKnown: true, want: 80, wantAutomatic: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, automatic := EffectiveCacheBytes(test.storage, test.maxSizeGB, test.free, test.cached, test.freeKnown)
			if got != test.want || automatic != test.wantAutomatic {
				t.Fatalf("EffectiveCacheBytes = %d (%.1f GiB), %v; want %d, %v", got, float64(got)/float64(gib), automatic, test.want, test.wantAutomatic)
			}
		})
	}
}

func TestShareBytesLeavesOutUnlimitedShares(t *testing.T) {
	shares := ShareBytes(100<<30, map[string]int{"huggingface": 60, "npm": 100})
	if len(shares) != 1 || shares["huggingface"] != 60<<30 {
		t.Fatalf("ShareBytes = %v", shares)
	}
}
