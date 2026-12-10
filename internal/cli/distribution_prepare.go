package cli

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"

	"depsilo/internal/distribution"
)

// The manifest accepts one target platform; preparation runs pip inside a
// container of exactly that platform so wheel tags and environment markers
// are evaluated for the target, not for the preparing machine.
const prepareTargetPlatform = "linux/amd64"

// prepareContainerDir is where requirements go in and wheels come out. /tmp
// exists in every Python image, and docker cp needs an existing parent.
const prepareContainerDir = "/tmp/depsilo-prepare"

// prepareTarget is printed by the target probe inside the container.
type prepareTarget struct {
	PythonVersion string `json:"python_version"`
	PythonABI     string `json:"python_abi"`
	PipVersion    string `json:"pip_version"`
	System        string `json:"system"`
	Machine       string `json:"machine"`
}

// prepareProbe reads the container's own interpreter, ABI tag and pip.
const prepareProbe = `import json, platform, pip
from pip._vendor.packaging import tags
print(json.dumps({"python_version": platform.python_version(), "python_abi": next(iter(tags.sys_tags())).abi,
"pip_version": pip.__version__, "system": platform.system(), "machine": platform.machine()}))`

type prepareOptions struct {
	requirements string
	python       string
	image        string
	name         string
	revision     string
	outDir       string
	serverURL    string
	stage        bool
}

func printDistributionPrepareHelp() {
	fmt.Println("Usage: depsilo distribution prepare --requirements FILE (--python X.Y | --image IMAGE)\n" +
		"         [--name NAME] [--revision REV] [--out DIR] [--no-stage] [--url URL] [--json]\n\n" +
		"Resolves FILE with native pip inside a linux/amd64 Python container, through\n" +
		"this Depsilo instance's PyPI route, downloads wheels only, and stages and\n" +
		"verifies the result as a dependency set ready for `distribution export`.\n" +
		"Requires Docker. Give exactly one of --python, which picks the official\n" +
		"python:X.Y-slim image, and --image, another linux/amd64 image with Python\n" +
		"and pip. The image is pinned by digest in the manifest. NAME defaults to\n" +
		"python and REV to the UTC time.\n" +
		"--out keeps manifest.json and objects/ in a new directory; --no-stage writes\n" +
		"only that directory. Index options, editable installs, local paths, direct\n" +
		"URLs and nested -r/-c files are rejected in FILE.")
}

func runDistributionPrepare(jsonMode bool, args []string) int {
	opts := prepareOptions{serverURL: getServerURL(), name: "python", stage: true}
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--no-stage":
			opts.stage = false
		case "--requirements", "-r", "--python", "--image", "--name", "--revision", "--out", "--url":
			option := args[i]
			i++
			if i >= len(args) || strings.TrimSpace(args[i]) == "" {
				return distributionCLIError(jsonMode, fmt.Errorf("%s requires a value", option))
			}
			switch option {
			case "--requirements", "-r":
				opts.requirements = args[i]
			case "--python":
				opts.python = args[i]
			case "--image":
				opts.image = args[i]
			case "--name":
				opts.name = args[i]
			case "--revision":
				opts.revision = args[i]
			case "--out":
				opts.outDir = args[i]
			case "--url":
				opts.serverURL = args[i]
			}
		default:
			return distributionCLIError(jsonMode, fmt.Errorf("unexpected argument %q; use distribution prepare --help", args[i]))
		}
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	result, err := prepareDistribution(ctx, opts)
	if err != nil {
		return distributionCLIError(jsonMode, err)
	}
	if !jsonMode {
		fmt.Println("Prepared dependency set:")
	}
	var formatted bytes.Buffer
	_ = json.Indent(&formatted, result, "", "  ")
	fmt.Println(formatted.String())
	var report struct {
		Staged       bool `json:"staged"`
		Verification struct {
			ContentStatus string `json:"content_status"`
		} `json:"verification"`
	}
	if json.Unmarshal(result, &report) != nil || (report.Staged && report.Verification.ContentStatus != "content_verified") {
		return 1
	}
	return 0
}

func prepareDistribution(ctx context.Context, opts prepareOptions) ([]byte, error) {
	if opts.requirements == "" {
		return nil, errors.New("prepare requires --requirements")
	}
	if (opts.python == "") == (opts.image == "") {
		return nil, errors.New("prepare requires exactly one of --python X.Y (official python:X.Y-slim image) or --image")
	}
	if opts.python != "" {
		if !regexp.MustCompile(`^3\.[0-9]{1,2}$`).MatchString(opts.python) {
			return nil, errors.New("--python must be a Python 3 minor version such as 3.11")
		}
		opts.image = "python:" + opts.python + "-slim"
	}
	if opts.revision == "" {
		opts.revision = time.Now().UTC().Format("20060102-150405")
	}
	if !distributionSetName(opts.name) || !distributionSetName(opts.revision) {
		return nil, errors.New("--name and --revision use lowercase letters, digits, '.', '_' and '-', up to 128 characters")
	}
	if !opts.stage && opts.outDir == "" {
		return nil, errors.New("--no-stage requires --out")
	}
	requirements, err := os.ReadFile(opts.requirements)
	if err != nil {
		return nil, errors.New("cannot read the requirements file")
	}
	if err := checkPrepareRequirements(requirements); err != nil {
		return nil, err
	}
	base, err := distributionServerURL(opts.serverURL)
	if err != nil {
		return nil, err
	}
	server := strings.TrimSuffix(base, "/api/v1/admin/distribution/sets")
	docker, err := exec.LookPath("docker")
	if err != nil {
		return nil, errors.New("prepare runs pip in a Docker container; install Docker or make `docker` available on PATH")
	}
	client := &http.Client{Timeout: 30 * time.Minute, CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	if opts.stage {
		if err := prepareStagingPreflight(ctx, client, base); err != nil {
			return nil, err
		}
	}
	hostNetwork := prepareUsesHostNetwork(ctx, docker, server)
	indexURL, trustedHost, err := containerIndexURL(server, hostNetwork)
	if err != nil {
		return nil, err
	}

	work, err := os.MkdirTemp("", "depsilo-prepare-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(work)
	clientImage, err := pinPrepareImage(ctx, docker, opts.image)
	if err != nil {
		return nil, err
	}
	target, err := runPrepareContainer(ctx, docker, clientImage, requirements, indexURL, trustedHost, hostNetwork, work)
	if err != nil {
		return nil, err
	}

	prepared := filepath.Join(work, "prepared")
	if opts.outDir != "" {
		if err := os.Mkdir(opts.outDir, 0o700); err != nil {
			return nil, fmt.Errorf("--out must name a directory that does not exist yet: %w", err)
		}
		prepared = opts.outDir
	} else if err := os.Mkdir(prepared, 0o700); err != nil {
		return nil, err
	}
	manifest, totalBytes, err := writePreparedSet(filepath.Join(work, "out", "wheels"), prepared, opts.name, opts.revision, clientImage, target)
	if err != nil {
		return nil, err
	}
	summary := map[string]any{
		"name": opts.name, "revision": opts.revision, "target": manifest.Target, "index_url": indexURL,
		"objects": len(manifest.Objects), "total_bytes": totalBytes, "staged": false,
	}
	if opts.outDir != "" {
		summary["prepared_dir"] = opts.outDir
	}
	if !opts.stage {
		return json.Marshal(summary)
	}
	staged, err := stageDistribution(func(method, path string, body io.Reader) ([]byte, error) {
		return distributionRequest(ctx, client, method, base+path, body)
	}, filepath.Join(prepared, "manifest.json"), filepath.Join(prepared, "objects"))
	if err != nil {
		return nil, fmt.Errorf("wheels were prepared but staging failed: %w", err)
	}
	var stagedReport struct {
		ID           string          `json:"id"`
		Verification json.RawMessage `json:"verification"`
	}
	if err := json.Unmarshal(staged, &stagedReport); err != nil {
		return nil, errors.New("server returned an invalid staging result")
	}
	summary["staged"], summary["id"], summary["verification"] = true, stagedReport.ID, stagedReport.Verification
	summary["next"] = "depsilo distribution export " + stagedReport.ID + " --out " + opts.name + "-" + opts.revision + ".depsilo-bundle.tar"
	return json.Marshal(summary)
}

// prepareStagingPreflight asks the instance, before Docker pulls an image or
// pip downloads anything, whether it will take the staging that ends the
// run: dependency sets must be enabled, and the token must belong to an
// account with the admin role and carry write access, as the staging routes
// require. Both requests only read.
func prepareStagingPreflight(ctx context.Context, client *http.Client, base string) error {
	server := strings.TrimSuffix(base, "/api/v1/admin/distribution/sets")
	refused := func(err error) error {
		return fmt.Errorf("%w; prepare stages the set with an administrator token from DEPSILO_TOKEN or ~/.config/depsilo/token, "+
			"or keeps the wheels unstaged with --no-stage --out DIR. Docker was not started", err)
	}
	resp, err := distributionSend(ctx, client, http.MethodGet, base+"?page=1&per_page=1", "application/json", nil, -1)
	if err != nil {
		return fmt.Errorf("cannot reach Depsilo at %s; check --url or DEPSILO_URL. Docker was not started", server)
	}
	_, err = distributionResponse(resp)
	_ = resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return refused(err)
	case err != nil:
		// 503 names the setting that enables dependency sets.
		return fmt.Errorf("%w. Docker was not started", err)
	}
	data, err := distributionRequest(ctx, client, http.MethodGet, server+"/api/v1/auth/me", nil)
	if err != nil {
		return refused(err)
	}
	var principal struct {
		Role     string `json:"role"`
		CanWrite bool   `json:"can_write"`
	}
	if json.Unmarshal(data, &principal) != nil {
		return errors.New("the instance returned an invalid account description. Docker was not started")
	}
	if principal.Role != "admin" {
		return refused(fmt.Errorf("the token belongs to an account with the %q role, and staging a dependency set needs the admin role", principal.Role))
	}
	if !principal.CanWrite {
		return refused(errors.New("the token is read-only, and staging a dependency set needs write access"))
	}
	return nil
}

// checkPrepareRequirements keeps the set to named packages from this
// instance's index. pip would otherwise honour index, link and editable
// options in the file, and fetch direct URLs and local paths, all of which
// bypass the index the set is meant to come from.
func checkPrepareRequirements(data []byte) error {
	allowedOptions := map[string]bool{"--pre": true, "--require-hashes": true, "--prefer-binary": true, "--only-binary": true}
	var logical []string
	var current strings.Builder
	scanner := bufio.NewScanner(bytes.NewReader(data))
	scanner.Buffer(make([]byte, 64*1024), 1<<20)
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasSuffix(line, `\`) {
			current.WriteString(strings.TrimSuffix(line, `\`) + " ")
			continue
		}
		current.WriteString(line)
		logical = append(logical, current.String())
		current.Reset()
	}
	if err := scanner.Err(); err != nil {
		return errors.New("cannot read the requirements file")
	}
	if current.Len() > 0 {
		logical = append(logical, current.String())
	}
	count := 0
	for number, line := range logical {
		if i := strings.Index(line, " #"); i >= 0 {
			line = line[:i]
		}
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "-") {
			option, _, _ := strings.Cut(strings.Fields(line)[0], "=")
			if !allowedOptions[option] {
				return fmt.Errorf("requirements line %d: option %s is not allowed; the set resolves only from this Depsilo instance and from this one file", number+1, option)
			}
			continue
		}
		requirement := line
		if i := strings.Index(line, " --hash"); i >= 0 {
			requirement = strings.TrimSpace(line[:i])
		}
		if strings.Contains(requirement, "://") || strings.Contains(requirement, "@") ||
			strings.HasPrefix(requirement, ".") || strings.HasPrefix(requirement, "/") || strings.HasPrefix(requirement, "~") ||
			strings.HasSuffix(requirement, ".whl") || strings.HasSuffix(requirement, ".tar.gz") || strings.HasSuffix(requirement, ".zip") {
			return fmt.Errorf("requirements line %d: only named packages are allowed, not direct URLs, VCS references or local paths", number+1)
		}
		count++
	}
	if count == 0 {
		return errors.New("the requirements file names no package")
	}
	return nil
}

// prepareHostOS is the operating system the CLI runs on; tests replace it.
var prepareHostOS = runtime.GOOS

func loopbackHost(host string) bool {
	ip := net.ParseIP(host)
	return host == "localhost" || (ip != nil && ip.IsLoopback())
}

// prepareUsesHostNetwork reports whether the container should share the
// host's network to reach a loopback instance. That works only with a native
// Linux engine on this machine; a Docker Desktop VM, OrbStack or a remote
// daemon has its own loopback, and reaches the host as host.docker.internal.
func prepareUsesHostNetwork(ctx context.Context, docker, server string) bool {
	u, err := url.Parse(server)
	if err != nil || !loopbackHost(u.Hostname()) || prepareHostOS != "linux" {
		return false
	}
	if host := os.Getenv("DOCKER_HOST"); host != "" && !strings.HasPrefix(host, "unix://") {
		return false
	}
	out, err := dockerOutput(ctx, docker, "info", "--format", "{{.OperatingSystem}}")
	if err != nil {
		return false
	}
	engine := strings.ToLower(out)
	return !strings.Contains(engine, "docker desktop") && !strings.Contains(engine, "orbstack")
}

// containerIndexURL turns the instance URL into the PyPI index a container
// can reach. Unless the container shares the host network, a loopback host
// becomes the Docker host gateway.
func containerIndexURL(server string, hostNetwork bool) (string, string, error) {
	u, err := url.Parse(server)
	if err != nil || u.Hostname() == "" {
		return "", "", errors.New("invalid server URL")
	}
	if loopbackHost(u.Hostname()) && !hostNetwork {
		if u.Port() != "" {
			u.Host = net.JoinHostPort("host.docker.internal", u.Port())
		} else {
			u.Host = "host.docker.internal"
		}
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/pypi/simple/"
	trusted := ""
	if u.Scheme == "http" {
		trusted = u.Hostname()
	}
	return u.String(), trusted, nil
}

// pinPrepareImage pulls the image for the target platform and returns it
// pinned by its registry digest, which the manifest requires.
func pinPrepareImage(ctx context.Context, docker, image string) (string, error) {
	if strings.ContainsAny(image, " \t\r\n") || strings.HasPrefix(image, "-") {
		return "", errors.New("invalid image name")
	}
	if out, err := dockerOutput(ctx, docker, "pull", "--quiet", "--platform", prepareTargetPlatform, image); err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", fmt.Errorf("pull %s for %s: %s\n%s", image, prepareTargetPlatform, out, pullFailureHint(image, out))
	}
	if strings.Contains(image, "@sha256:") {
		return image, nil
	}
	out, err := dockerOutput(ctx, docker, "image", "inspect", "--platform", prepareTargetPlatform, "--format", "{{json .RepoDigests}}", image)
	if err != nil {
		return "", fmt.Errorf("inspect %s: %s", image, out)
	}
	var digests []string
	if json.Unmarshal([]byte(strings.TrimSpace(out)), &digests) != nil || len(digests) == 0 {
		return "", fmt.Errorf("%s has no registry digest; pull it from a registry or pass --image NAME@sha256:DIGEST", image)
	}
	repository := image
	if i := strings.LastIndex(repository, ":"); i > strings.LastIndex(repository, "/") {
		repository = repository[:i]
	}
	// RepoDigests names the repository as the registry knows it, such as
	// python@sha256:..., while the requested name may carry its tag.
	_, digest, ok := strings.Cut(digests[0], "@")
	if !ok {
		return "", fmt.Errorf("unexpected digest %q for %s", digests[0], image)
	}
	return repository + "@" + digest, nil
}

// pullFailureHint says what to do about a failed pull. The --python images
// come from Docker Hub, which networks in mainland China usually cannot reach
// without a registry mirror; the same image from any reachable registry
// works, because the manifest pins whichever image ran by its digest.
func pullFailureHint(image, output string) string {
	switch {
	case strings.Contains(output, "Cannot connect to the Docker daemon") ||
		strings.Contains(output, "permission denied while trying to connect to the Docker daemon"):
		return "The Docker engine is not running, or this user may not use it: start Docker, or set DOCKER_HOST to an engine this user can reach."
	case strings.Contains(output, "no matching manifest"):
		return "The image has no " + prepareTargetPlatform + " variant; --image must name a " + prepareTargetPlatform + " image with Python and pip."
	case strings.Contains(output, "manifest unknown") || strings.Contains(output, "not found") || strings.Contains(output, "does not exist"):
		return "The registry has no such image or tag, or wants a docker login first: check --python or --image."
	}
	registry, repository := imageRegistry(image)
	if registry != "docker.io" {
		return "Check that this Docker engine can reach " + registry + ", and sign in with docker login if it needs credentials."
	}
	return "Docker Hub may be unreachable from this network, as it usually is in mainland China without a registry mirror. " +
		"Pass the same image from a registry or mirror this Docker engine can reach, for example --image <mirror-host>/" + repository +
		", or set registry-mirrors in the Docker daemon configuration."
}

// imageRegistry splits an image reference into the registry it is pulled
// from and its repository there, by Docker's rule: the first component names
// a registry when it holds a dot or a colon, or is localhost. Docker Hub keeps
// official images under library/.
func imageRegistry(image string) (registry, repository string) {
	first, rest, found := strings.Cut(image, "/")
	if found && (strings.ContainsAny(first, ".:") || first == "localhost") {
		switch first {
		case "docker.io", "index.docker.io", "registry-1.docker.io":
			image = rest
		default:
			return first, rest
		}
	}
	if !strings.Contains(image, "/") {
		image = "library/" + image
	}
	return "docker.io", image
}

// runPrepareContainer downloads wheels in a fresh container. It copies files
// in and out with docker cp, so it also works with a remote Docker daemon.
func runPrepareContainer(ctx context.Context, docker, image string, requirements []byte, indexURL, trustedHost string, hostNetwork bool, work string) (prepareTarget, error) {
	var target prepareTarget
	suffix := make([]byte, 6)
	if _, err := rand.Read(suffix); err != nil {
		return target, err
	}
	name := "depsilo-prepare-" + hex.EncodeToString(suffix)
	download := []string{"python", "-m", "pip", "download", "--isolated", "--no-cache-dir", "--disable-pip-version-check",
		"--only-binary=:all:", "--index-url", indexURL}
	if trustedHost != "" {
		download = append(download, "--trusted-host", trustedHost)
	}
	download = append(download, "-r", prepareContainerDir+"/requirements.txt", "-d", prepareContainerDir+"/wheels")
	script := "set -e\n" + shellJoin(download) + "\npython -c " + shellQuote(prepareProbe) + " > " + prepareContainerDir + "/target.json\n"
	inputs := filepath.Join(work, "in")
	if err := os.Mkdir(inputs, 0o700); err != nil {
		return target, err
	}
	if err := os.WriteFile(filepath.Join(inputs, "requirements.txt"), requirements, 0o600); err != nil {
		return target, err
	}
	network := "--add-host=host.docker.internal:host-gateway"
	if hostNetwork {
		network = "--network=host"
	}
	if out, err := dockerOutput(ctx, docker, "create", "--name", name, "--pull=never", "--platform", prepareTargetPlatform,
		network, "--entrypoint", "sh", image, "-c", script); err != nil {
		return target, fmt.Errorf("create the preparation container: %s", out)
	}
	defer func() {
		_, _ = dockerOutput(context.WithoutCancel(ctx), docker, "rm", "--force", name)
	}()
	if out, err := dockerOutput(ctx, docker, "cp", inputs+"/.", name+":"+prepareContainerDir); err != nil {
		return target, fmt.Errorf("copy the requirements into the container: %s", out)
	}
	if out, err := dockerOutput(ctx, docker, "start", "--attach", name); err != nil {
		hint := ""
		unreachable := strings.Contains(out, "NewConnectionError") || strings.Contains(out, "Connection refused") ||
			strings.Contains(out, "Failed to establish a new connection")
		if unreachable && strings.Contains(indexURL, "://host.docker.internal") {
			hint = "\nThe container reaches this instance through the Docker host gateway, which cannot reach an address Depsilo binds only on 127.0.0.1; set server.host so the Docker network can reach it, or pass --url with an address it can."
		}
		return target, fmt.Errorf("pip could not download every requirement as a wheel through %s:\n%s%s", indexURL, lastLines(out, 25), hint)
	}
	if out, err := dockerOutput(ctx, docker, "cp", name+":"+prepareContainerDir+"/.", filepath.Join(work, "out")); err != nil {
		return target, fmt.Errorf("copy the wheels out of the container: %s", out)
	}
	raw, err := os.ReadFile(filepath.Join(work, "out", "target.json"))
	if err != nil || json.Unmarshal(bytes.TrimSpace(raw), &target) != nil {
		return target, errors.New("the container did not report its Python target")
	}
	if target.System != "Linux" || target.Machine != "x86_64" {
		return target, fmt.Errorf("the container runs %s/%s, not %s", target.System, target.Machine, prepareTargetPlatform)
	}
	return target, nil
}

var wheelFilenameParts = regexp.MustCompile(`^([A-Za-z0-9][A-Za-z0-9_.]*)-([A-Za-z0-9_.!+]+)-`)

// writePreparedSet copies the downloaded wheels into objects/<sha256> and
// writes a manifest the server accepts.
func writePreparedSet(wheels, prepared, name, revision, image string, target prepareTarget) (distribution.Manifest, int64, error) {
	manifest := distribution.Manifest{Format: distribution.ManifestFormat, Name: name, Revision: revision, Ecosystem: "pypi",
		Target: distribution.Target{OS: "linux", Architecture: "amd64", PythonVersion: target.PythonVersion,
			PythonABI: target.PythonABI, PipVersion: target.PipVersion, ClientImage: image}}
	entries, err := os.ReadDir(wheels)
	if err != nil {
		return manifest, 0, errors.New("pip downloaded no files")
	}
	objects := filepath.Join(prepared, "objects")
	if err := os.Mkdir(objects, 0o700); err != nil {
		return manifest, 0, err
	}
	var total int64
	for _, entry := range entries {
		filename := entry.Name()
		if !entry.Type().IsRegular() || !strings.HasSuffix(filename, ".whl") {
			return manifest, 0, fmt.Errorf("pip produced %s, which is not a wheel; only wheels can be prepared", filename)
		}
		parts := wheelFilenameParts.FindStringSubmatch(filename)
		if parts == nil {
			return manifest, 0, fmt.Errorf("cannot read the package and version of %s", filename)
		}
		data, err := os.ReadFile(filepath.Join(wheels, filename))
		if err != nil {
			return manifest, 0, err
		}
		sum := sha256.Sum256(data)
		digest := hex.EncodeToString(sum[:])
		if err := os.WriteFile(filepath.Join(objects, digest), data, 0o600); err != nil {
			return manifest, 0, err
		}
		total += int64(len(data))
		manifest.Objects = append(manifest.Objects, distribution.Object{SHA256: digest, Size: int64(len(data)), Kind: "wheel",
			Filename: filename, Package: distribution.NormalizeProject(parts[1]), Version: parts[2]})
	}
	if len(manifest.Objects) == 0 {
		return manifest, 0, errors.New("pip downloaded no wheels")
	}
	sort.Slice(manifest.Objects, func(i, j int) bool { return manifest.Objects[i].Filename < manifest.Objects[j].Filename })
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return manifest, 0, err
	}
	raw = append(raw, '\n')
	if _, err := distribution.ParseManifest(raw); err != nil {
		return manifest, 0, fmt.Errorf("the prepared files do not form a valid dependency set: %w", err)
	}
	return manifest, total, os.WriteFile(filepath.Join(prepared, "manifest.json"), raw, 0o600)
}

func dockerOutput(ctx context.Context, docker string, args ...string) (string, error) {
	var output bytes.Buffer
	cmd := exec.CommandContext(ctx, docker, args...)
	cmd.Stdout, cmd.Stderr = &output, &output
	err := cmd.Run()
	return strings.TrimSpace(output.String()), err
}

func lastLines(text string, n int) string {
	lines := strings.Split(strings.TrimRight(text, "\n"), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}

func shellJoin(args []string) string {
	quoted := make([]string, len(args))
	for i, arg := range args {
		quoted[i] = shellQuote(arg)
	}
	return strings.Join(quoted, " ")
}
