package apt

import "strings"

// CacheKey returns the cache key for an APT repository path.
func CacheKey(repo, filepath string) string {
	return "apt/" + repo + "/" + strings.TrimPrefix(filepath, "/")
}
