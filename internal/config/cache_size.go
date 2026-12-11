package config

const (
	gibibyte = int64(1) << 30
	// automaticCacheFloor is the size an automatic cache keeps when half of
	// the available space is smaller, as long as the disk has room for it.
	automaticCacheFloor = 10 * gibibyte
	// automaticCacheFloorPercent bounds that floor on a small disk.
	automaticCacheFloorPercent = 80
	// automaticCacheCeiling caps an automatic cache on a very large disk.
	automaticCacheCeiling = 1024 * gibibyte
	// automaticS3CacheBytes is the automatic size on S3, which has no free
	// space to measure.
	automaticS3CacheBytes = 100 * gibibyte
	// automaticUnknownCacheBytes is the automatic size where free space
	// cannot be read (Windows).
	automaticUnknownCacheBytes = 20 * gibibyte
	// SmallCacheWarningBytes is the automatic size under which Depsilo warns
	// at start that the cache disk is nearly full.
	SmallCacheWarningBytes = gibibyte
)

// EffectiveCacheBytes is the package cache size for one run. A positive
// maxSizeGB is a fixed size. Zero is automatic:
//   - local storage: half of the available space, which is the free space on
//     the cache filesystem plus what the cache already holds; when that is
//     under 10 GiB, 10 GiB or 80% of the available space, whichever is
//     smaller; at most 1 TiB, and at least 1 byte;
//   - S3: 100 GiB;
//   - free space unknown: 20 GiB.
//
// The size is always positive, as cache retention requires: a full disk with
// an empty cache gets a cache that stores next to nothing, with the warning
// of a small size, instead of stopping startup. It is computed once per
// start, so a running download never sees the cache shrink.
func EffectiveCacheBytes(storageType string, maxSizeGB int, free, cached int64, freeKnown bool) (bytes int64, automatic bool) {
	if maxSizeGB > 0 {
		return int64(maxSizeGB) * gibibyte, false
	}
	if storageType == "s3" {
		return automaticS3CacheBytes, true
	}
	if !freeKnown {
		return automaticUnknownCacheBytes, true
	}
	available := max(free, 0) + max(cached, 0)
	size := available / 2
	if size < automaticCacheFloor {
		size = min(automaticCacheFloor, available*automaticCacheFloorPercent/100)
	}
	return max(min(size, automaticCacheCeiling), 1), true
}

// ShareBytes converts [cache.ecosystem_share_percent] into byte caps of the
// effective cache size. A share of 100 is no limit and is left out.
func ShareBytes(effective int64, percent map[string]int) map[string]int64 {
	shares := make(map[string]int64, len(percent))
	for name, value := range percent {
		if value < 1 || value >= 100 {
			continue
		}
		shares[name] = effective / 100 * int64(value)
	}
	return shares
}
