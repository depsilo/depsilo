package packagekey

import (
	"regexp"
	"strings"

	"depsilo/internal/gomoduleidentity"
	"depsilo/internal/packagepolicy"
)

// ParsePypiFilename extracts (package, version) only from PyPI artifact
// filenames whose identity fields are unambiguous: PEP 427 wheels and strict
// PEP 625 `<normalized-name>-<normalized-version>.tar.gz` sdists.
//
// PyPI normalizes underscores and hyphens in package names to a
// single form on the wire ("simple_index" → "simple-index" or the
// other way around depending on era) but the wheel/sdist filename
// uses the package's PEP 427 / 625-normalized form. We accept either
// shape from the URL and reconstruct the version.
//
// Returns "" / "" when parsing fails.
func ParsePypiFilename(filename string) (pkg, version string) {
	// Wheel: <distribution>-<version>(-<build>)?-<python>-<abi>-<platform>.whl
	if strings.HasSuffix(filename, ".whl") {
		base := strings.TrimSuffix(filename, ".whl")
		parts := strings.Split(base, "-")
		// Distribution and version are normalized to single tokens. A wheel has
		// exactly five fields, or six when the optional build tag is present.
		if len(parts) != 5 && len(parts) != 6 {
			return "", ""
		}
		for _, part := range parts {
			if part == "" {
				return "", ""
			}
		}
		if parts[1][0] < '0' || parts[1][0] > '9' {
			return "", ""
		}
		if len(parts) == 6 && (parts[2][0] < '0' || parts[2][0] > '9') {
			return "", ""
		}
		return parts[0], parts[1]
	}

	// PEP 625's normalized distribution and version do not contain hyphens,
	// making the one separator below authoritative. Legacy sdists and other
	// archive formats require index provenance and deliberately return empty.
	if strings.HasSuffix(filename, ".tar.gz") {
		base := strings.TrimSuffix(filename, ".tar.gz")
		if strings.Count(base, "-") != 1 {
			return "", ""
		}
		pkg, version, _ = strings.Cut(base, "-")
		if pkg == "" || version == "" {
			return "", ""
		}
		return pkg, version
	}
	return "", ""
}

// CanonicalPyPIName applies the PEP 503 identity rule: ASCII case-folding plus
// collapse of every run of '.', '_' and '-' to one '-'. File names spell one
// project in several ways (Flask-2.0.1, flask-3.0.0); its records share this
// one. Callers validate names; this only makes valid aliases equal.
func CanonicalPyPIName(packageName string) string {
	var normalized strings.Builder
	normalized.Grow(len(packageName))
	separator := false
	for _, character := range strings.ToLower(packageName) {
		if character == '.' || character == '_' || character == '-' {
			separator = true
			continue
		}
		if separator {
			normalized.WriteByte('-')
			separator = false
		}
		normalized.WriteRune(character)
	}
	if separator {
		normalized.WriteByte('-')
	}
	return normalized.String()
}

// ParseCargoCratePath extracts (crate, version) from the cargo
// Sparse-Registry download URL: /api/v1/crates/<crate>/<version>/download
// Returns "", "" when the path doesn't match.
func ParseCargoCratePath(path string) (crate, version string) {
	// Strip any leading /, then split.
	p := strings.TrimPrefix(path, "/")
	parts := strings.Split(p, "/")
	// Expect ["api", "v1", "crates", "<crate>", "<version>", "download"]
	if len(parts) < 6 {
		return "", ""
	}
	if parts[0] != "api" || parts[1] != "v1" || parts[2] != "crates" || parts[5] != "download" {
		return "", ""
	}
	return parts[3], parts[4]
}

// gemVersion and gemPlatform match the two parts of a gem's file name after
// its name, `<gem>-<version>[-<platform>].gem`. A version holds no hyphen, but
// a platform (arm64-darwin-23) and a name (rails-3-extras) may contain a
// segment that looks like one, so the platform is matched by how it begins.
var (
	gemVersion  = regexp.MustCompile(`^[0-9]+(\.[0-9A-Za-z]+)*$`)
	gemPlatform = regexp.MustCompile(`^(x86|x64|x86_64|i[3-6]86|amd64|aarch64|arm|arm64|armv[0-9]\w*|universal|s390x|riscv\w*|loongarch\w*|mips\w*|ppc|ppc64|ppc64le|powerpc|powerpc64|powerpc64le|sparc|hppa\w*|wasm32|` +
		`java|jruby|dalvik|dotnet|mswin|mingw|cygwin|windows|darwin|linux|freebsd|netbsd\w*|openbsd|solaris|aix|hpux|wasi|android)[0-9]*([-.].*)?$|^[0-9a-f]{8}$`)
)

// lenientFilePath is path as a lenient server reads it, which ignores a
// trailing slash, a ";" parameter, and trailing dots and spaces.
func lenientFilePath(path string) string {
	path = strings.TrimRight(path, "/")
	directory, file := path[:strings.LastIndexByte(path, '/')+1], path[strings.LastIndexByte(path, '/')+1:]
	file, _, _ = strings.Cut(file, ";")
	return directory + strings.TrimRight(file, ". ")
}

// HasFileType reports whether path names a file with one of the extensions, also
// as a lenient server reads it and in any letter case.
func HasFileType(path string, extensions ...string) bool {
	file := strings.ToLower(lenientFilePath(path))
	for _, extension := range extensions {
		if strings.HasSuffix(file, extension) {
			return true
		}
	}
	return false
}

// debianHyphenName matches <name>-<version>-<architecture>, which some vendors
// name their packages, such as Elastic: elasticsearch-8.0.0-amd64.
var debianHyphenName = regexp.MustCompile(`^(.+?)-([0-9].*?)(-(amd64|arm64|armhf|armel|i386|all|ppc64el|riscv64|s390x|x86_64|aarch64))?$`)

// parseDebianFilename splits the file name of a binary package without its
// extension: <name>_<version>_<architecture>. The epoch is not part of it.
func parseDebianFilename(base string) (name, version string) {
	if strings.Contains(strings.TrimSuffix(base, "-x86_64"), "_") {
		name, rest, _ := strings.Cut(base, "_")
		version, _, _ := strings.Cut(rest, "_")
		return name, version
	}
	if match := debianHyphenName.FindStringSubmatch(base); match != nil && len(base) <= maxFilenameLength {
		return match[1], match[2]
	}
	return base, ""
}

// maxFilenameLength is the longest file name that is searched for a version.
// File systems allow no longer one, and the search gets expensive with the
// length, which a client chooses.
const maxFilenameLength = 255

// CutGemPath splits the download path of a gem, gems/<file>, which may lie
// below the repository of a server that holds several.
func CutGemPath(path string) (repository, file string, ok bool) {
	slash := strings.LastIndexByte(path, '/')
	repository, ok = strings.CutSuffix("/"+path[:slash+1], "/gems/")
	return strings.TrimPrefix(repository, "/"), path[slash+1:], ok
}

// ParseRubygemsFilename extracts (gem, version) from the file name of a gem.
// The version leaves out the platform: nokogiri-1.16.5-x86_64-linux.gem is
// nokogiri 1.16.5, the release that advisories name.
func ParseRubygemsFilename(filename string) (gem, version string) {
	base, ok := strings.CutSuffix(filename, ".gem")
	if !ok || len(filename) > maxFilenameLength {
		return "", ""
	}
	for i := 1; i < len(base); i++ {
		if base[i] != '-' {
			continue
		}
		version, platform, hasPlatform := strings.Cut(base[i+1:], "-")
		if gemVersion.MatchString(version) && (!hasPlatform || gemPlatform.MatchString(platform)) {
			return base[:i], version
		}
	}
	return "", ""
}

// ParseMavenPath extracts (coord, version) from a Maven Central path
// `/g1/g2/.../artifact/version/artifact-version.jar` where coord is
// the canonical "group:artifact" Maven coordinate, the package name that
// policy rules, approvals and quarantine events use.
// The extension is deliberately not enumerated: Maven packaging types may use
// arbitrary extensions. Metadata and malformed layout paths return "", "".
func ParseMavenPath(path string) (coord, version string) {
	p := strings.TrimPrefix(path, "/")
	parts := strings.Split(p, "/")
	// Need at least <g>/<a>/<v>/<file>.
	if len(parts) < 4 {
		return "", ""
	}
	for _, part := range parts {
		if part == "" || part == "." || part == ".." {
			return "", ""
		}
	}
	filename := parts[len(parts)-1]
	version = parts[len(parts)-2]
	artifact := parts[len(parts)-3]
	if filename == "maven-metadata.xml" || strings.HasSuffix(filename, ".lastUpdated") ||
		filename == "_remote.repositories" {
		return "", ""
	}
	prefix := artifact + "-"
	if artifact == "" || version == "" || !strings.HasPrefix(filename, prefix) {
		return "", ""
	}
	artifactSuffix := strings.TrimPrefix(filename, prefix)
	if !mavenArtifactSuffixMatchesVersion(artifactSuffix, version) {
		return "", ""
	}
	group := strings.Join(parts[:len(parts)-3], ".")
	if group == "" {
		return "", ""
	}
	return group + ":" + artifact, version
}

// mavenPackageTypes are the files a Maven repository delivers a package in.
var mavenPackageTypes = []string{
	".jar", ".war", ".ear", ".rar", ".aar", ".zip", ".7z", ".pack.gz",
	".tar", ".tar.gz", ".tgz", ".tar.bz2", ".tbz2", ".tar.xz", ".txz", ".tar.zst",
	".hpi", ".jpi", ".nbm", ".nar", ".kar", ".sar", ".par", ".swc", ".klib", ".apk", ".aab", ".wasm",
	".rpm", ".deb", ".msi", ".dmg", ".pkg", ".exe", ".bin", ".sh", ".dll", ".so", ".dylib", ".jnilib",
}

// MavenCoordinate returns the coordinate and version whose policy decides on a
// download from a Maven repository. For a file of a package type, the
// directories <group>/<artifact>/<version>/ name them, whatever the file is
// called: a classifier may look like part of a version (netty-1.0-8u202.jar),
// and a file need not repeat the version at all. Other files belong to a
// package when their name repeats it, as ParseMavenPath requires; repository
// metadata and directories do not.
//
// unidentified is set for a file of a package that the layout does not name.
func MavenCoordinate(path string) (coord, version string, unidentified bool) {
	path = lenientFilePath(path)
	directory, file := path[:strings.LastIndexByte(path, '/')+1], path[strings.LastIndexByte(path, '/')+1:]
	if isMavenMetadata(file) || strings.HasSuffix("/"+directory, "/.index/") && strings.HasPrefix(file, "nexus-maven-repository-index") {
		return "", "", false
	}
	if parent, _ := ParseMavenPath(strings.TrimSuffix(directory, "/")); parent != "" {
		// A server may ignore what follows the name of a file.
		return "", "", true
	}
	coord, version = ParseMavenPath(path)
	if coord == "" {
		if !HasFileType(path, mavenPackageTypes...) {
			return "", "", false
		}
		coord, version = mavenDirectories(path)
	}
	if !validPackageName("maven", coord) {
		return "", "", true
	}
	return coord, version, false
}

// isMavenMetadata reports whether a file describes a repository rather than one
// release, or is the checksum or signature of such a file.
func isMavenMetadata(file string) bool {
	file, _ = cutMavenSidecar(file)
	return file == "maven-metadata.xml" || file == "archetype-catalog.xml"
}

// cutMavenSidecar returns the file that a checksum or signature file is for.
func cutMavenSidecar(file string) (base string, sidecar bool) {
	for _, suffix := range mavenSidecars {
		if base, found := strings.CutSuffix(file, suffix); found {
			return base, true
		}
	}
	return file, false
}

// ivyTypes are common directories of file types in the Ivy layout, which sbt
// publishes in.
var ivyTypes = map[string]bool{
	"jars": true, "srcs": true, "docs": true, "poms": true, "ivys": true, "bundles": true, "zips": true, "wars": true, "ears": true,
}

var (
	startsWithDigit = regexp.MustCompile(`^v?[0-9]`)
	containsDigit   = regexp.MustCompile(`[0-9]`)
)

// mavenDirectories reads a coordinate and version from the directories of a
// file: <group>/<artifact>/<version>/<file>, or in the Ivy layout
// <group>/<artifact>[/scala_<version>][/sbt_<version>]/<version>/<type>/<file>.
// A type holds no digit and follows a version, which begins with one. The Ivy
// group is one directory with dots, or several.
func mavenDirectories(path string) (coord, version string) {
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	for _, part := range parts {
		if part == "" || part == "." || part == ".." {
			return "", ""
		}
	}
	n := len(parts)
	if n < 4 {
		return "", ""
	}
	if afterVersion := startsWithDigit.MatchString(parts[n-3]); ivyTypes[parts[n-2]] || afterVersion && !containsDigit.MatchString(parts[n-2]) {
		if !afterVersion {
			return "", ""
		}
		artifact := n - 4
		for artifact > 0 && (strings.HasPrefix(parts[artifact], "scala_") || strings.HasPrefix(parts[artifact], "sbt_")) {
			artifact--
		}
		if artifact < 1 {
			return "", ""
		}
		group := parts[artifact-1]
		if !strings.Contains(group, ".") {
			group = strings.Join(parts[:artifact], ".")
		}
		return group + ":" + parts[artifact], parts[n-3]
	}
	return strings.Join(parts[:n-3], ".") + ":" + parts[n-3], parts[n-2]
}

// validPackageName reports whether an ecosystem allows the name for a package.
func validPackageName(ecosystem, name string) bool {
	dialect, err := packagepolicy.DialectFor(ecosystem)
	if err != nil {
		return false
	}
	_, err = dialect.NormalizePackageName(name)
	return err == nil
}

func mavenArtifactSuffixMatchesVersion(suffix, baseVersion string) bool {
	if suffix == "" || baseVersion == "" {
		return false
	}

	// The directory version is authoritative.  Once it has been removed from
	// the filename, only the artifact extension or a classifier followed by an
	// extension may remain.  In particular, accepting any separator here would
	// make `.../1.0/app-1.0.0.jar` look like a 1.0 artifact (the `.0` is a
	// version continuation, not an extension).
	if strings.HasPrefix(suffix, baseVersion) {
		return mavenArtifactRemainderIsValid(strings.TrimPrefix(suffix, baseVersion))
	}

	// Unique Maven snapshots replace the literal SNAPSHOT token in the
	// filename with yyyyMMdd.HHmmss-buildNumber while retaining the directory
	// baseVersion (for example, 1.0-SNAPSHOT → 1.0-20260901.010203-7.jar).
	if !strings.HasSuffix(baseVersion, "-SNAPSHOT") {
		return false
	}
	base := strings.TrimSuffix(baseVersion, "SNAPSHOT")
	if !strings.HasPrefix(suffix, base) {
		return false
	}
	unique := strings.TrimPrefix(suffix, base)
	if len(unique) < len("20060102.150405-1.x") {
		return false
	}
	for index := 0; index < 8; index++ {
		if !mavenASCIIDigit(unique[index]) {
			return false
		}
	}
	if unique[8] != '.' {
		return false
	}
	for index := 9; index < 15; index++ {
		if !mavenASCIIDigit(unique[index]) {
			return false
		}
	}
	if unique[15] != '-' {
		return false
	}
	index := 16
	for index < len(unique) && mavenASCIIDigit(unique[index]) {
		index++
	}
	if index == 16 || index == len(unique) {
		return false
	}
	return mavenArtifactRemainderIsValid(unique[index:])
}

// mavenArtifactRemainderIsValid validates the part after an exact directory
// version. Maven's repository layout permits either `.extension` or
// `-classifier.extension`; extension chains such as `.tar.gz` and sidecar
// suffixes such as `.jar.sha256` are retained. A leading digit (or a known
// version qualifier) in the first extension/classifier token is rejected so a
// longer version cannot be accepted merely because it has the directory
// version as a prefix.
func mavenArtifactRemainderIsValid(remainder string) bool {
	if len(remainder) < 2 || (remainder[0] != '.' && remainder[0] != '-') {
		return false
	}

	if remainder[0] == '.' {
		extension := remainder[1:]
		parts := strings.Split(extension, ".")
		if len(parts) == 0 || mavenVersionLikeMavenToken(parts[0]) {
			return false
		}
		for _, part := range parts {
			if !mavenArtifactTokenIsValid(part) {
				return false
			}
		}
		return true
	}

	// Use the final dot as the extension boundary. This keeps classifiers such
	// as `linux.x86_64` valid while still requiring a non-empty extension.
	extensionIndex := strings.LastIndexByte(remainder, '.')
	if extensionIndex <= 1 || extensionIndex == len(remainder)-1 {
		return false
	}
	classifier := remainder[1:extensionIndex]
	extension := remainder[extensionIndex+1:]
	if mavenVersionLikeMavenToken(classifier) || !mavenClassifierIsValid(classifier) {
		return false
	}
	return mavenArtifactTokenIsValid(extension)
}

func mavenClassifierIsValid(classifier string) bool {
	if classifier == "" {
		return false
	}
	for _, part := range strings.Split(classifier, ".") {
		if !mavenArtifactTokenIsValid(part) {
			return false
		}
	}
	return true
}

func mavenArtifactTokenIsValid(token string) bool {
	if token == "" {
		return false
	}
	for index := 0; index < len(token); index++ {
		character := token[index]
		if (character >= 'a' && character <= 'z') ||
			(character >= 'A' && character <= 'Z') ||
			(character >= '0' && character <= '9') ||
			character == '-' || character == '_' || character == '+' {
			continue
		}
		return false
	}
	return true
}

func mavenASCIIDigit(character byte) bool {
	return character >= '0' && character <= '9'
}

func mavenVersionLikeMavenToken(token string) bool {
	if token == "" || mavenASCIIDigit(token[0]) {
		return true
	}
	lower := strings.ToLower(token)
	for _, qualifier := range []string{
		"alpha", "a", "beta", "b", "milestone", "m", "rc", "cr",
		"snapshot", "final", "ga", "release", "sp",
	} {
		if lower == qualifier {
			return true
		}
		if strings.HasPrefix(lower, qualifier) {
			suffix := lower[len(qualifier):]
			if suffix != "" {
				allDigits := true
				for index := 0; index < len(suffix); index++ {
					if !mavenASCIIDigit(suffix[index]) {
						allDigits = false
						break
					}
				}
				if allDigits {
					return true
				}
			}
		}
	}
	return false
}

// ParseNugetPath extracts (id, version) from
// <base>/<id>/<version>/<id>.<version>.nupkg, the download shape that the
// NuGet protocol fixes. The base is the feed's own choice, announced in its
// service index: nuget.org uses v3-flatcontainer/, BaGet v3/package/. NuGet
// ids are lowercased on the wire; we preserve whatever case is in the URL
// because policy rules, approvals and the blocklist normalize the id when
// they compare it.
func ParseNugetPath(path string) (id, version string) {
	id, version, filename := nugetPackageFile(path)
	if id == "" || !strings.EqualFold(filename, id+"."+version+".nupkg") {
		return "", ""
	}
	return id, version
}

// nugetPackageFile splits <base>/<id>/<version>/<filename>.
func nugetPackageFile(path string) (id, version, filename string) {
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	if len(parts) < 3 {
		return "", "", ""
	}
	id, version, filename = parts[len(parts)-3], parts[len(parts)-2], parts[len(parts)-1]
	if id == "" || version == "" {
		return "", "", ""
	}
	return id, version, filename
}

// ParseCondaPath extracts (channel/name, version) from
// /<channel>/<arch>/<name>-<version>-<build>.conda or .tar.bz2.
// Policy rules, approvals and quarantine events name a conda package
// "<channel>/<name>", so "numpy" in the conda-forge channel is
// "conda-forge/numpy". The name stands alone when the Upstream's own URL
// holds the channel.
//
// anaconda.org serves a channel under further addresses, which are not part of
// its name: /t/<token>/<channel> with an access token, and
// <channel>/label/<label> or <channel>/channel/<label> for the files with one
// label. It also ignores the letter case of a channel, as Package Rules do.
func ParseCondaPath(path string) (pkg, version string) {
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	for _, part := range parts {
		if part == "" {
			return "", ""
		}
	}
	name, version := parseCondaFilename(parts[len(parts)-1])
	if name == "" {
		return "", ""
	}
	channel := parts[:max(len(parts)-2, 0)]
	if len(channel) > 2 && channel[0] == "t" {
		channel = channel[2:]
	}
	for i := range max(len(channel)-1, 0) {
		if strings.EqualFold(channel[i], "label") || strings.EqualFold(channel[i], "channel") {
			channel = channel[:i]
			break
		}
	}
	return strings.Join(append(channel[:len(channel):len(channel)], name), "/"), version
}

// parseCondaFilename splits <name>-<version>-<build>. Only the name may
// contain hyphens, so the last two separate the version and the build.
func parseCondaFilename(filename string) (name, version string) {
	base, ok := strings.CutSuffix(filename, ".conda")
	if !ok {
		base, ok = strings.CutSuffix(filename, ".tar.bz2")
	}
	last := strings.LastIndex(base, "-")
	if !ok || last <= 0 {
		return "", ""
	}
	mid := strings.LastIndex(base[:last], "-")
	if mid <= 0 {
		return "", ""
	}
	return base[:mid], base[mid+1 : last]
}

// cranArchives are the file types of R packages: sources, Windows binaries and
// macOS binaries.
var cranArchives = []string{".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst", ".tar", ".zip", ".tgz"}

// ParseCranPath extracts (pkg, version) from the download path of an R
// package, <pkg>_<version> with the extension of a package. The file name is
// enough: a repository keeps packages in many directories, such as
// src/contrib/, src/contrib/Archive/<pkg>/, src/contrib/4.4.0/Recommended/,
// bin/windows/contrib/<r>/ or, on Posit Package Manager,
// __linux__/<distribution>/latest/src/contrib/. R itself adds the platform to
// the name of a binary built on Linux, <pkg>_<version>_R_<platform>.tar.gz.
//
// Underscore is the CRAN convention separating package and version,
// distinct from PyPI's hyphen. Outside a directory of packages (contrib/),
// only a valid name and version make a file a package.
func ParseCranPath(path string) (pkg, version string) {
	path = lenientFilePath(path)
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	for _, part := range parts {
		if part == "" || part == "." || part == ".." {
			return "", ""
		}
	}
	for _, extension := range cranArchives {
		base, ok := strings.CutSuffix(parts[len(parts)-1], extension)
		if !ok {
			continue
		}
		pkg, version, _ = strings.Cut(base, "_")
		version, _, _ = strings.Cut(version, "_R_")
		if version == "" || strings.Contains(version, "_") || !validPackageName("cran", pkg) {
			return "", ""
		}
		if !inCranContrib(path) {
			if _, err := packagepolicy.NormalizeVersion("cran", version); err != nil {
				return "", ""
			}
		}
		return pkg, version
	}
	return "", ""
}

func inCranContrib(path string) bool {
	return strings.Contains("/"+path, "/contrib/")
}

// IsUnidentifiedCranPackage reports whether path names a file of a package
// type in a directory of packages that ParseCranPath cannot read. Such files
// elsewhere are not packages, such as the sources of R itself.
func IsUnidentifiedCranPackage(path string) bool {
	if !HasFileType(path, cranArchives...) || !inCranContrib(path) {
		return false
	}
	pkg, _ := ParseCranPath(path)
	return pkg == ""
}

// versionForms are the versions of charts and npm archives, strictest first:
// the semantic version Helm and npm require, then what older charts use, with
// other than three numbers (v0.15-alpha.3) or only one.
var versionForms = []*regexp.Regexp{
	regexp.MustCompile(`^v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$`),
	regexp.MustCompile(`^v?[0-9]+(\.[0-9]+)+([-+][0-9A-Za-z.+-]+)?$`),
	regexp.MustCompile(`^v?[0-9]+([-+][0-9A-Za-z.+-]+)?$`),
}

// splitSemVerFilename splits <name>-<version> at the first hyphen that a
// complete version follows. Both parts may contain hyphens, but a version
// starts with dotted numbers, which a name rarely ends with.
func splitSemVerFilename(base string) (name, version string) {
	if len(base) > maxFilenameLength {
		return "", ""
	}
	for _, form := range versionForms {
		for i := 1; i < len(base); i++ {
			if base[i] == '-' && form.MatchString(base[i+1:]) {
				return base[:i], base[i+1:]
			}
		}
	}
	return "", ""
}

// ParseHelmPath extracts (chart, version) from a Helm chart download
// path like /<chart>-<version>.tgz. Helm packages everything in a
// flat namespace per repo, so we just need the chart name + version.
func ParseHelmPath(path string) (chart, version string) {
	file := path[strings.LastIndex(path, "/")+1:]
	for _, extension := range helmArchives {
		if strings.HasSuffix(strings.ToLower(file), extension) {
			return splitSemVerFilename(file[:len(file)-len(extension)])
		}
	}
	return "", ""
}

var helmArchives = []string{".tgz", ".tar.gz"}

// ParseAlpinePath extracts ("<branch>/<repo>/<arch>/<name>", version)
// from /<branch>/<repo>/<arch>/<name>-<version>.apk, also below another
// directory. The combined key is the package name in policy rules, approvals
// and quarantine events. It has fewer parts when the path does, because the
// Upstream's own URL holds the branch, for example.
func ParseAlpinePath(path string) (pkg, version string) {
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	for _, part := range parts {
		if part == "" {
			return "", ""
		}
	}
	name, version := parseAlpineFilename(parts[len(parts)-1])
	if name == "" {
		return "", ""
	}
	directories := parts[:len(parts)-1]
	directories = directories[max(len(directories)-3, 0):]
	return strings.Join(append(directories[:len(directories):len(directories)], name), "/"), version
}

var alpineVersion = regexp.MustCompile(`^(.+)-([0-9][^-]*(?:-r[0-9]+)?)\.apk$`)

// parseAlpineFilename splits <name>-<version>[-r<revision>]. Only the name may
// contain further hyphens; Alpine's own packages always carry a revision.
func parseAlpineFilename(filename string) (name, version string) {
	if len(filename) > maxFilenameLength {
		return "", ""
	}
	if match := alpineVersion.FindStringSubmatch(filename); match != nil {
		return match[1], match[2]
	}
	return "", ""
}

// ParseDockerPath extracts (image, tag) from /v2/<image>/manifests/<tag>.
// image may contain slashes ("library/alpine" or "owner/myimage").
// Returns "", "" for blob requests or other v2 endpoints.
func ParseDockerPath(path string) (image, tag string) {
	p := strings.TrimPrefix(path, "/")
	if !strings.HasPrefix(p, "v2/") {
		return "", ""
	}
	const sep = "/manifests/"
	idx := strings.Index(p, sep)
	if idx < 0 {
		return "", ""
	}
	image = p[len("v2/"):idx]
	tag = p[idx+len(sep):]
	if image == "" || tag == "" {
		return "", ""
	}
	// Strip everything after the tag (a digest reference in /manifests/
	// would arrive as "sha256:..." which is fine to pass through; a
	// trailing slash or query strings shouldn't reach here).
	return image, tag
}

// DecodeGoModulePath decodes the escaped module path of a module proxy
// request. The first element of a module path contains a dot; elements
// without one before it belong to the address, such as cached-only/ of
// proxy.golang.org or the repository of a server that holds several.
func DecodeGoModulePath(escaped string) (string, error) {
	if module, ok := goModule(escaped); ok {
		escaped = module
	}
	return gomoduleidentity.DecodeProxyPath(escaped)
}

func goModule(escaped string) (module string, ok bool) {
	for module = escaped; module != ""; {
		first, rest, _ := strings.Cut(module, "/")
		if strings.Contains(first, ".") {
			return module, true
		}
		module = rest
	}
	return "", false
}

// ParseGoZipPath extracts (module, version) from a GOPROXY zip
// download path like "github.com/user/repo/@v/v1.2.3.zip". The module
// portion is decoded from the proxy's escaped form ("!a" → 'A', per
// golang.org/x/mod/module) so it matches advisory/registry spellings.
// Only .zip paths parse — .info/.mod are metadata, not artifacts.
func ParseGoZipPath(path string) (module, version string) {
	i := strings.Index(path, "/@v/")
	if i <= 0 || !strings.HasSuffix(path, ".zip") {
		return "", ""
	}
	escapedVersion := strings.TrimSuffix(path[i+len("/@v/"):], ".zip")
	module, err := DecodeGoModulePath(path[:i])
	if err != nil {
		return "", ""
	}
	version, err = gomoduleidentity.DecodeProxyVersion(escapedVersion)
	if err != nil {
		return "", ""
	}
	return module, version
}
