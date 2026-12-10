package cli

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"depsilo/internal/api/admin"
	"github.com/gin-gonic/gin"
)

func TestPrepareRequirementsAllowOnlyNamedPackagesFromTheIndex(t *testing.T) {
	allowed := "# pinned closure\n--require-hashes\nrequests[socks]==2.32.3 \\\n    --hash=sha256:70761cfe03c773ceb22aa2f671b4757976145175cdfca038c02654d061d6dcc6\n" +
		"colorama==0.4.6 ; sys_platform == \"win32\"  # windows only\n--only-binary=:all:\n"
	if err := checkPrepareRequirements([]byte(allowed)); err != nil {
		t.Fatalf("pip-compile style requirements were refused: %v", err)
	}
	for name, file := range map[string]string{
		"index url":       "--index-url https://pypi.org/simple\nrequests\n",
		"short index":     "-i https://mirror.example/simple\nrequests\n",
		"extra index":     "--extra-index-url=https://extra.example/simple\nrequests\n",
		"find links":      "-f ./wheels\nrequests\n",
		"editable":        "-e .\n",
		"nested file":     "-r base.txt\n",
		"constraints":     "-c constraints.txt\nrequests\n",
		"direct url":      "requests @ https://example.com/requests-2.0-py3-none-any.whl\n",
		"vcs":             "git+https://github.com/psf/requests\n",
		"local path":      "./vendor/requests\n",
		"local wheel":     "requests-2.0-py3-none-any.whl\n",
		"no package":      "# nothing here\n\n",
		"no-binary":       "--no-binary :all:\nrequests\n",
		"trusted host":    "--trusted-host evil.example\nrequests\n",
		"continued index": "requests \\\n--index-url https://pypi.org/simple\n",
	} {
		if err := checkPrepareRequirements([]byte(file)); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestPrepareIndexURLReachesLoopbackInstancesThroughTheDockerHost(t *testing.T) {
	for server, want := range map[string][2]string{
		"http://127.0.0.1:23333":      {"http://host.docker.internal:23333/pypi/simple/", "host.docker.internal"},
		"http://localhost:8080/":      {"http://host.docker.internal:8080/pypi/simple/", "host.docker.internal"},
		"http://[::1]:23333":          {"http://host.docker.internal:23333/pypi/simple/", "host.docker.internal"},
		"https://depsilo.lan":         {"https://depsilo.lan/pypi/simple/", ""},
		"http://10.0.0.5:23333/depot": {"http://10.0.0.5:23333/depot/pypi/simple/", "10.0.0.5"},
	} {
		index, trusted, err := containerIndexURL(server, false)
		if err != nil || index != want[0] || trusted != want[1] {
			t.Errorf("%s -> %q %q %v; want %q %q", server, index, trusted, err, want[0], want[1])
		}
	}
}

func prepareTestWheel(t *testing.T, project, version string) []byte {
	t.Helper()
	var buf bytes.Buffer
	archive := zip.NewWriter(&buf)
	entry, err := archive.Create(project + "-" + version + ".dist-info/METADATA")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(entry, "Metadata-Version: 2.1\nName: "+project+"\nVersion: "+version+"\n")
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// fakeDocker stands in for the Docker CLI: it records every call, reports a
// registry digest, and copies a prepared container output directory out.
const fakeDocker = `#!/bin/sh
printf '%s\n' "$*" >> "$FAKE_DOCKER_LOG"
case "$1" in
pull) if [ -n "$FAKE_DOCKER_PULL_ERROR" ]; then echo "$FAKE_DOCKER_PULL_ERROR"; exit 1; fi ;;
rm|create) exit 0 ;;
info) echo "${FAKE_DOCKER_OS:-Ubuntu 24.04 LTS}" ;;
image) echo '["python@sha256:` + "1111111111111111111111111111111111111111111111111111111111111111" + `"]' ;;
start) if [ -n "$FAKE_DOCKER_FAIL" ]; then echo "ERROR: No matching distribution found for nosuchpkg"; exit 1; fi ;;
cp) case "$2" in
    *:*) mkdir -p "$3" && cp -R "$FAKE_DOCKER_OUT/." "$3/" ;;
    *) mkdir -p "$FAKE_DOCKER_IN" && cp -R "$2" "$FAKE_DOCKER_IN/" ;;
    esac ;;
esac
`

// prepareFixture puts the fake docker first on PATH, with a container output
// of two wheels and a target report, and returns the requirements file and
// the log of docker calls.
func prepareFixture(t *testing.T) (dir, requirements, log string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake docker is a POSIX shell script")
	}
	previousOS := prepareHostOS
	prepareHostOS = "darwin"
	t.Cleanup(func() { prepareHostOS = previousOS })
	dir = t.TempDir()
	bin := filepath.Join(dir, "bin")
	out := filepath.Join(dir, "container-out")
	for _, path := range []string{bin, filepath.Join(out, "wheels")} {
		if err := os.MkdirAll(path, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(fakeDocker), 0o700); err != nil {
		t.Fatal(err)
	}
	wheels := map[string][]byte{
		"typing_extensions-4.12.2-py3-none-any.whl": prepareTestWheel(t, "typing_extensions", "4.12.2"),
		"idna-3.10-py3-none-any.whl":                prepareTestWheel(t, "idna", "3.10"),
	}
	for name, data := range wheels {
		if err := os.WriteFile(filepath.Join(out, "wheels", name), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	target := `{"python_version": "3.11.15", "python_abi": "cp311", "pip_version": "24.0", "system": "Linux", "machine": "x86_64"}`
	if err := os.WriteFile(filepath.Join(out, "target.json"), []byte(target+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	requirements = filepath.Join(dir, "requirements.txt")
	if err := os.WriteFile(requirements, []byte("idna==3.10\ntyping-extensions==4.12.2\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	log = filepath.Join(dir, "docker.log")
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("FAKE_DOCKER_LOG", log)
	t.Setenv("FAKE_DOCKER_OUT", out)
	t.Setenv("FAKE_DOCKER_IN", filepath.Join(dir, "container-in"))
	t.Setenv("DEPSILO_TOKEN", "token")
	return dir, requirements, log
}

// prepareMe answers GET /api/v1/auth/me for an account.
func prepareMe(role string, canWrite bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"username": "operator", "role": role, "can_write": canWrite})
	}
}

func TestDistributionPrepareStagesTheContainerWheels(t *testing.T) {
	dir, requirements, log := prepareFixture(t)
	store := transferCLIStore(t)
	gin.SetMode(gin.TestMode)
	h := admin.NewDistributionHandler(store, nil)
	router := gin.New()
	router.GET("/api/v1/auth/me", prepareMe("admin", true))
	router.GET("/api/v1/admin/distribution/sets", h.List)
	router.POST("/api/v1/admin/distribution/sets", h.Stage)
	router.PUT("/api/v1/admin/distribution/sets/:id/objects/:digest", h.Put)
	router.POST("/api/v1/admin/distribution/sets/:id/verify", h.Verify)
	server := httptest.NewServer(router)
	defer server.Close()

	keep := filepath.Join(dir, "kept")
	output, code := captureCLIStdout(t, func() int {
		return Run("distribution", []string{"prepare", "--requirements", requirements, "--python", "3.11",
			"--name", "web", "--revision", "v1", "--out", keep, "--url", server.URL, "--json"})
	})
	var report struct {
		ID           string `json:"id"`
		Staged       bool   `json:"staged"`
		Objects      int    `json:"objects"`
		Next         string `json:"next"`
		Verification struct {
			ContentStatus string `json:"content_status"`
		} `json:"verification"`
	}
	if code != 0 || json.Unmarshal([]byte(output), &report) != nil || !report.Staged || report.Objects != 2 ||
		report.Verification.ContentStatus != "content_verified" || !strings.Contains(report.Next, "export "+report.ID) {
		t.Fatalf("prepare code=%d output=%s", code, output)
	}
	set, err := store.Get(context.Background(), report.ID)
	if err != nil {
		t.Fatal(err)
	}
	m := set.Manifest
	if m.Name != "web" || m.Revision != "v1" || m.Target.PythonVersion != "3.11.15" || m.Target.PythonABI != "cp311" ||
		m.Target.PipVersion != "24.0" || m.Target.ClientImage != "python@sha256:"+strings.Repeat("1", 64) || len(m.Objects) != 2 {
		t.Fatalf("staged manifest: %+v", m)
	}
	for _, o := range m.Objects {
		if (o.Package != "idna" || o.Version != "3.10") && (o.Package != "typing-extensions" || o.Version != "4.12.2") {
			t.Fatalf("object identity: %+v", o)
		}
	}
	if _, err := os.Stat(filepath.Join(keep, "manifest.json")); err != nil {
		t.Fatalf("--out did not keep the manifest: %v", err)
	}
	calls, _ := os.ReadFile(log)
	for _, want := range []string{
		"pull --quiet --platform linux/amd64 python:3.11-slim",
		"--platform linux/amd64 --add-host=host.docker.internal:host-gateway --entrypoint sh python@sha256:",
		"--index-url' 'http://host.docker.internal:",
		"'--trusted-host' 'host.docker.internal'",
	} {
		if !strings.Contains(string(calls), want) {
			t.Fatalf("docker calls lack %q:\n%s", want, calls)
		}
	}
	if copied, err := os.ReadFile(filepath.Join(dir, "container-in", "requirements.txt")); err != nil || !strings.Contains(string(copied), "idna==3.10") {
		t.Fatalf("requirements were not copied into the container: %v", err)
	}

	t.Setenv("FAKE_DOCKER_FAIL", "1")
	output, code = captureCLIStdout(t, func() int {
		return Run("distribution", []string{"prepare", "--requirements", requirements, "--python", "3.11", "--url", server.URL, "--json"})
	})
	if code == 0 || !strings.Contains(output, "No matching distribution found for nosuchpkg") {
		t.Fatalf("pip failure code=%d output=%s", code, output)
	}
	if strings.Contains(output, "server.host") {
		t.Fatalf("a missing package was blamed on the listen address: %s", output)
	}
}

// prepare ends by staging the wheels. A disabled feature, a missing token or
// one that may not stage once surfaced only after the image pull and pip;
// the instance is now asked first, and Docker does not start.
func TestDistributionPrepareChecksTheInstanceBeforeDocker(t *testing.T) {
	dir, requirements, log := prepareFixture(t)
	gin.SetMode(gin.TestMode)
	enabled := admin.NewDistributionHandler(transferCLIStore(t), nil)
	unauthorized := func(c *gin.Context) {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "UNAUTHORIZED", "message": "authentication required"})
	}
	closed := httptest.NewServer(http.NotFoundHandler())
	closed.Close()
	for name, test := range map[string]struct {
		routes func(*gin.Engine)
		url    string
		want   []string
	}{
		"dependency sets disabled": {
			routes: func(r *gin.Engine) {
				r.GET("/api/v1/admin/distribution/sets", admin.NewDistributionHandler(nil, nil).List)
			},
			want: []string{"HTTP 503", "set [distribution] enabled = true in config.toml"},
		},
		"no valid token": {
			routes: func(r *gin.Engine) { r.GET("/api/v1/admin/distribution/sets", unauthorized) },
			want:   []string{"HTTP 401: authentication required", "DEPSILO_TOKEN", "--no-stage --out DIR"},
		},
		"account without the admin role": {
			routes: func(r *gin.Engine) {
				r.GET("/api/v1/admin/distribution/sets", enabled.List)
				r.GET("/api/v1/auth/me", prepareMe("readonly", false))
			},
			want: []string{`"readonly" role`, "needs the admin role", "DEPSILO_TOKEN"},
		},
		"read-only token": {
			routes: func(r *gin.Engine) {
				r.GET("/api/v1/admin/distribution/sets", enabled.List)
				r.GET("/api/v1/auth/me", prepareMe("admin", false))
			},
			want: []string{"the token is read-only", "needs write access"},
		},
		"unreachable instance": {
			url:  closed.URL,
			want: []string{"cannot reach Depsilo at " + closed.URL, "--url or DEPSILO_URL"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			url := test.url
			if test.routes != nil {
				router := gin.New()
				test.routes(router)
				server := httptest.NewServer(router)
				defer server.Close()
				url = server.URL
			}
			output, code := captureCLIStdout(t, func() int {
				return Run("distribution", []string{"prepare", "--requirements", requirements, "--python", "3.11", "--url", url, "--json"})
			})
			var report struct {
				Error string `json:"error"`
			}
			if code != 1 || json.Unmarshal([]byte(output), &report) != nil {
				t.Fatalf("prepare code=%d output=%s, want a refusal", code, output)
			}
			for _, want := range append(test.want, "Docker was not started") {
				if !strings.Contains(report.Error, want) {
					t.Errorf("error %q does not contain %q", report.Error, want)
				}
			}
			if calls, err := os.ReadFile(log); err == nil {
				t.Fatalf("docker ran before the instance accepted the staging:\n%s", calls)
			}
		})
	}

	// Without staging nothing needs the token or the feature: the wheels are
	// only kept in --out.
	router := gin.New()
	router.GET("/api/v1/admin/distribution/sets", admin.NewDistributionHandler(nil, nil).List)
	server := httptest.NewServer(router)
	defer server.Close()
	keep := filepath.Join(dir, "unstaged")
	output, code := captureCLIStdout(t, func() int {
		return Run("distribution", []string{"prepare", "--requirements", requirements, "--python", "3.11",
			"--no-stage", "--out", keep, "--url", server.URL, "--json"})
	})
	if code != 0 || !strings.Contains(output, `"staged": false`) {
		t.Fatalf("prepare --no-stage code=%d output=%s", code, output)
	}
	if _, err := os.Stat(filepath.Join(keep, "manifest.json")); err != nil {
		t.Fatalf("--no-stage did not keep the manifest: %v", err)
	}
}

// Networks in mainland China usually cannot reach Docker Hub, where the
// --python images come from, without a registry mirror. A failed pull says
// how to use one instead of leaving only Docker's message.
func TestDistributionPreparePullFailureNamesAReachableRegistry(t *testing.T) {
	dir, requirements, log := prepareFixture(t)
	t.Setenv("FAKE_DOCKER_PULL_ERROR", `Error response from daemon: Get "https://registry-1.docker.io/v2/": net/http: request canceled while waiting for connection (Client.Timeout exceeded while awaiting headers)`)
	output, code := captureCLIStdout(t, func() int {
		return Run("distribution", []string{"prepare", "--requirements", requirements, "--python", "3.12",
			"--no-stage", "--out", filepath.Join(dir, "kept"), "--url", "http://127.0.0.1:9", "--json"})
	})
	var report struct {
		Error string `json:"error"`
	}
	if code != 1 || json.Unmarshal([]byte(output), &report) != nil {
		t.Fatalf("prepare with a failing pull: code=%d output=%s", code, output)
	}
	for _, want := range []string{"pull python:3.12-slim for linux/amd64: Error response from daemon",
		"Docker Hub may be unreachable", "--image <mirror-host>/library/python:3.12-slim", "registry-mirrors"} {
		if !strings.Contains(report.Error, want) {
			t.Errorf("error %q does not contain %q", report.Error, want)
		}
	}
	if calls, _ := os.ReadFile(log); strings.Contains(string(calls), "create") {
		t.Fatalf("prepare went on after the failed pull:\n%s", calls)
	}
}

func TestPreparePullFailureHint(t *testing.T) {
	timeout := `Error response from daemon: Get "https://registry-1.docker.io/v2/": dial tcp: i/o timeout`
	for _, test := range []struct{ image, output, want string }{
		{"python:3.11-slim", timeout, "--image <mirror-host>/library/python:3.11-slim"},
		{"docker.io/library/python:3.11-slim", timeout, "--image <mirror-host>/library/python:3.11-slim"},
		{"team/python:3.11", timeout, "--image <mirror-host>/team/python:3.11"},
		{"mirror.example.cn:5000/library/python:3.11-slim", timeout, "reach mirror.example.cn:5000"},
		{"localhost/python:3.11", timeout, "reach localhost"},
		{"python:3.99-slim", "manifest for python:3.99-slim not found: manifest unknown: manifest unknown", "no such image or tag"},
		{"arm/python:3.11", "no matching manifest for linux/amd64 in the manifest list entries", "no linux/amd64 variant"},
		{"python:3.11-slim", "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?", "start Docker"},
		{"python:3.11-slim", "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock", "this user may not use it"},
	} {
		if got := pullFailureHint(test.image, test.output); !strings.Contains(got, test.want) {
			t.Errorf("hint for %s after %q = %q, want it to contain %q", test.image, test.output, got, test.want)
		}
	}
}

func TestDistributionPrepareRejectsInvalidOptionsBeforeDocker(t *testing.T) {
	requirements := filepath.Join(t.TempDir(), "requirements.txt")
	if err := os.WriteFile(requirements, []byte("requests==2.32.3\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", t.TempDir())
	for _, args := range [][]string{
		{"--requirements", requirements},
		{"--requirements", requirements, "--python", "3.11", "--image", "python:3.11"},
		{"--requirements", requirements, "--python", "2.7"},
		{"--requirements", requirements, "--python", "3.11", "--name", "Web"},
		{"--requirements", requirements, "--python", "3.11", "--no-stage"},
		{"--requirements", requirements, "--python", "3.11", "--bogus"},
	} {
		if _, code := captureCLIStdout(t, func() int { return Run("distribution", append([]string{"prepare", "--json"}, args...)) }); code != 1 {
			t.Fatalf("%v was accepted", args)
		}
	}
	output, code := captureCLIStdout(t, func() int {
		return Run("distribution", []string{"prepare", "--requirements", requirements, "--python", "3.11", "--json"})
	})
	if code != 1 || !strings.Contains(output, "Docker") {
		t.Fatalf("missing docker: code=%d output=%s", code, output)
	}
}

func TestPrepareSharesTheHostNetworkOnlyWithALocalLinuxEngine(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake docker is a POSIX shell script")
	}
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(fakeDocker), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FAKE_DOCKER_LOG", filepath.Join(t.TempDir(), "docker.log"))
	previousOS := prepareHostOS
	t.Cleanup(func() { prepareHostOS = previousOS })
	docker := filepath.Join(bin, "docker")
	for _, c := range []struct {
		name, hostOS, engine, dockerHost, server string
		want                                     bool
	}{
		{"native linux engine", "linux", "Ubuntu 24.04 LTS", "", "http://127.0.0.1:23333", true},
		{"local unix socket", "linux", "Debian GNU/Linux 12", "unix:///var/run/docker.sock", "http://localhost:23333", true},
		{"docker desktop on linux", "linux", "Docker Desktop", "", "http://127.0.0.1:23333", false},
		{"remote daemon", "linux", "Ubuntu 24.04 LTS", "tcp://build-host:2376", "http://127.0.0.1:23333", false},
		{"macOS", "darwin", "OrbStack", "", "http://127.0.0.1:23333", false},
		{"routable instance", "linux", "Ubuntu 24.04 LTS", "", "http://10.0.0.5:23333", false},
	} {
		prepareHostOS = c.hostOS
		t.Setenv("FAKE_DOCKER_OS", c.engine)
		t.Setenv("DOCKER_HOST", c.dockerHost)
		if got := prepareUsesHostNetwork(context.Background(), docker, c.server); got != c.want {
			t.Errorf("%s: host network = %v, want %v", c.name, got, c.want)
		}
	}
	index, trusted, err := containerIndexURL("http://127.0.0.1:23333", true)
	if err != nil || index != "http://127.0.0.1:23333/pypi/simple/" || trusted != "127.0.0.1" {
		t.Fatalf("host-network index = %q %q %v", index, trusted, err)
	}
}
