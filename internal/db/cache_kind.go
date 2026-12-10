package db

import "depsilo/internal/adapter/packagekey"

// GoSumDBKeyPrefix starts every cache key of the Go adapter's checksum
// database relay. The answers are verification data that the go command
// checks against the database's public key itself: metadata, never a
// dependency artifact, and no index an operator can list or refresh.
const GoSumDBKeyPrefix = "go/sumdb/"

// ClassifyCacheKind derives whether a generated adapter cache key is metadata
// or a dependency artifact. packagekey.Classify owns the knowledge; the kind
// is persisted only for listings and dashboards.
func ClassifyCacheKind(adapterType, key string) string {
	if packagekey.Classify(adapterType, key).Metadata {
		return CacheKindMetadata
	}
	return CacheKindArtifact
}
