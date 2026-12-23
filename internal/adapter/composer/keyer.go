package composer

import "net/url"

func PackagesCacheKey() string {
	return "composer/packages.json"
}

func MetadataCacheKey(vendor, pkg string) string {
	return "composer/p2/" + vendor + "/" + pkg + ".json"
}

func DevMetadataCacheKey(vendor, pkg string) string {
	return "composer/p2/" + vendor + "/" + pkg + "~dev.json"
}

// DistCacheKey names an archive by its release and its source reference.
// Releases often share a reference (a package split out of a monorepo, a
// release candidate tagged again as final), and each keeps its own entry, so
// the hash ledger, snapshots and SBOMs know every one of them. The version is
// escaped: a branch name may hold slashes.
func DistCacheKey(vendor, pkg, version, reference, ext string) string {
	return "composer/dist/" + vendor + "/" + pkg + "/" + url.PathEscape(version) + "/" + reference + "." + ext
}
