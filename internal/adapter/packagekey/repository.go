package packagekey

import "strings"

// Repository returns the directories of a cache key that name one of several
// repositories below an Upstream, or "" when the file lies at the top. Two
// files of one release in different repositories need not be the same package.
// Conda and Alpine are left out: their package names hold the repository.
func Repository(adapterType, key string) string {
	path := strings.TrimPrefix(key, adapterType+"/")
	switch adapterType {
	case "apt":
		repository, _, _ := strings.Cut(path, "/")
		return repository
	case "go":
		escaped, _, _ := strings.Cut(path, "/@v/")
		if module, ok := goModule(escaped); ok {
			return strings.TrimSuffix(escaped, module)
		}
	case "rubygems":
		repository, _, _ := CutGemPath(path)
		return repository
	case "nuget":
		if parts := strings.Split(path, "/"); len(parts) > 3 {
			return strings.Join(parts[:len(parts)-3], "/")
		}
	case "cran":
		for _, directory := range []string{"src/", "bin/"} {
			if at := strings.Index("/"+path, "/"+directory); at >= 0 {
				return path[:at]
			}
		}
		return path[:strings.LastIndexByte(path, '/')+1]
	case "helm":
		return path[:strings.LastIndexByte(path, '/')+1]
	case "maven":
		// Only the Ivy layout shows where the group begins.
		if coordinate, _, _ := MavenCoordinate(path); coordinate != "" {
			group, _, _ := strings.Cut(coordinate, ":")
			if at := strings.Index("/"+path, "/"+group+"/"); at >= 0 {
				return path[:at]
			}
		}
	}
	return ""
}
