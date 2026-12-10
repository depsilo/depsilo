package api

import "depsilo/internal/config"

// purgeableEcosystems lists the adapter types whose packages an operator may
// purge from the cache: every served ecosystem and every configured extra
// index ("extra:<name>").
func purgeableEcosystems(served []string, extraIndexes []config.ExtraIndexConfig) []string {
	ecosystems := append([]string(nil), served...)
	for _, index := range extraIndexes {
		ecosystems = append(ecosystems, "extra:"+index.Name)
	}
	return ecosystems
}
