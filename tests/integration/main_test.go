//go:build integration

package integration

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"depsilo/tests/mock"
)

var (
	depsiloURL string
	mockServer *mock.MockUpstream
	// pypiOfficial is the second PyPI pool member; it publishes the core
	// metadata that mockServer, like many mirrors, omits.
	pypiOfficial *mock.MockUpstream
	testDir      string
)

// integrationCascadeToken is shared by the parent config and the cascade
// child tests. Changing it must change both sides.
const integrationCascadeToken = "integration-cascade-token-0123456789"

func TestMain(m *testing.M) {
	os.Exit(runIntegrationTests(m))
}

func runIntegrationTests(m *testing.M) int {
	// 1. Create temp dir
	var err error
	testDir, err = os.MkdirTemp("", "depsilo-test-*")
	if err != nil {
		fmt.Fprintf(os.Stderr, "create temp dir: %v\n", err)
		return 1
	}
	defer os.RemoveAll(testDir)

	// 2. Start mock upstream
	mockServer = mock.NewMockUpstream()
	mockServer.RegisterAll()
	defer mockServer.Close()
	pypiOfficial = mock.NewMockUpstream()
	pypiOfficial.RegisterPyPICoreMetadata()
	defer pypiOfficial.Close()

	// 3. Generate test config
	port := getFreePort()
	depsiloURL = fmt.Sprintf("http://127.0.0.1:%d", port)
	writeTestConfig(testDir, mockServer.URL(), pypiOfficial.URL(), port)

	// 4. Start Depsilo in background with cancellable context
	ctx, cancel := context.WithCancel(context.Background())
	depsiloDone, err := startDepsilo(ctx, testDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "start depsilo: %v\n", err)
		cancel()
		return 1
	}

	// 5. Wait for ready
	if err := waitForReady(depsiloURL+"/ready", 15*time.Second); err != nil {
		fmt.Fprintf(os.Stderr, "depsilo not ready: %v\n", err)
		cancel()
		if shutdownErr := waitForDepsiloShutdown(depsiloDone); shutdownErr != nil {
			fmt.Fprintf(os.Stderr, "stop depsilo after readiness failure: %v\n", shutdownErr)
		}
		return 1
	}

	// 6. Record the blocklist before any package request, then download the
	// npm and Go data the blocklist tests read; every other ecosystem
	// downloads on its first use.
	if err := primeBlocklist(); err != nil {
		fmt.Fprintf(os.Stderr, "prime the blocklist: %v\n", err)
		cancel()
		if shutdownErr := waitForDepsiloShutdown(depsiloDone); shutdownErr != nil {
			fmt.Fprintf(os.Stderr, "stop depsilo after the blocklist failure: %v\n", shutdownErr)
		}
		return 1
	}

	// 7. Run tests
	code := m.Run()

	// 8. Shutdown Depsilo before mock server closes
	cancel()
	if err := waitForDepsiloShutdown(depsiloDone); err != nil {
		fmt.Fprintf(os.Stderr, "stop depsilo: %v\n", err)
		code = 1
	}

	return code
}

func writeTestConfig(dir, upstreamURL, pypiOfficialURL string, port int) {
	cfg := fmt.Sprintf(`
[server]
host = "127.0.0.1"
port = %d

[database]
driver = "sqlite"
dsn = "%s/test.db"

[storage]
type = "local"
path = "%s/cache"

# Metadata revalidates after 2s so the revalidation tests run in test time;
# artifacts never expire whatever this is.
[cache]
max_size_gb = 1
metadata_ttl = "2s"
lru_threshold = 90

[cascade]
enabled = true
token = "%s"

[auth]
jwt_secret = "integration-artifact-signing-secret-0123456789abcdef"

[supply_chain]
min_release_age_enabled = false

# The malicious blocklist syncs from the mock's OSV bucket, which marks
# npm "malicious-pkg" as malware, driving the end-to-end 451
# MALICIOUS_BLOCKED test. The age-gate switch above does not disable the
# blocklist: malware blocking is checker step 0, before threshold logic.
[supply_chain.blocklist]
enabled = true
sync_interval = "1h"
mirror_url = "%s"

# Tamper detection ships enabled by default: it records first-seen hashes
# and alerts when a refill after eviction or purge brings different bytes.
[supply_chain.tamper_detection]
enabled = true

[[pypi.upstreams]]
name = "mock"
url = "%s"
priority = 1

[[pypi.upstreams]]
name = "official"
url = "%s"
priority = 2

[[apt.upstreams]]
name = "mock"
url = "%s"
priority = 1

[[npm.upstreams]]
name = "mock"
url = "%s"
priority = 1

[[go.upstreams]]
name = "mock"
url = "%s"
priority = 1

[[cargo.upstreams]]
name = "mock"
url = "%s"
priority = 1

[[maven.upstreams]]
name = "mock"
url = "%s"
priority = 1

[[rubygems.upstreams]]
name = "mock"
url = "%s"
priority = 1

[[composer.upstreams]]
name = "mock"
url = "%s"
priority = 1

[[nuget.upstreams]]
name = "mock"
url = "%s"
priority = 1

[[conda.upstreams]]
name = "mock"
url = "%s"
priority = 1

	[[cran.upstreams]]
	name = "mock"
	url = "%s"
	priority = 1

	[[alpine.upstreams]]
	name = "mock"
	url = "%s"
	priority = 1

	[[helm.upstreams]]
	name = "mock"
url = "%s"
priority = 1

[[huggingface.upstreams]]
name = "mock"
url = "%s"
priority = 1

[[extra_indexes]]
name = "mock"
path = "extra-mock"
simple_path = "/extra"

[[extra_indexes.upstreams]]
name = "mock"
url = "%s"
priority = 1

[docker]
default_registry = "mock"

[[docker.registries]]
name = "mock"
url = "%s"
`, port, dir, dir, integrationCascadeToken,
		upstreamURL, // blocklist mirror_url (the mock's OSV bucket)
		upstreamURL, pypiOfficialURL, upstreamURL, upstreamURL, upstreamURL,
		upstreamURL, upstreamURL, upstreamURL, upstreamURL,
		upstreamURL, upstreamURL, upstreamURL, upstreamURL,
		upstreamURL, upstreamURL, upstreamURL, upstreamURL)

	os.WriteFile(dir+"/config.toml", []byte(cfg), 0644)
}

func startDepsilo(ctx context.Context, dir string) (<-chan error, error) {
	// Resolve project root
	root, _ := os.Getwd()
	if _, err := os.Stat(root + "/go.mod"); err != nil {
		root, _ = filepath.Abs(root + "/../..")
	}

	// Build once, then run the actual CLI binary. Using `go run` here leaves its
	// compiled child alive when CommandContext only terminates the Go wrapper.
	binary := filepath.Join(dir, "depsilo-integration")
	build := exec.Command("go", "build", "-o", binary, "./cmd/depsilo")
	build.Dir = root
	if output, err := build.CombinedOutput(); err != nil {
		return nil, fmt.Errorf("build integration binary: %w: %s", err, output)
	}

	// Exercise the same public CLI entry point documented for operators.
	cmd := exec.CommandContext(ctx, binary, "serve")
	cmd.Dir = root
	cmd.Env = append(os.Environ(),
		"DEPSILO_CONFIG="+dir+"/config.toml",
		"DEPSILO_AUTH_JWT_SECRET=test-only-0123456789abcdef0123456789abcdef",
		"DEPSILO_ADMIN_USERNAME=admin",
		"DEPSILO_ADMIN_PASSWORD="+integrationAdminPassword,
	)
	// Discard output to avoid "I/O incomplete" on test exit. Give the server a
	// short graceful-shutdown window before CommandContext force-kills it.
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	cmd.Cancel = func() error {
		err := cmd.Process.Signal(syscall.SIGTERM)
		if errors.Is(err, os.ErrProcessDone) {
			return nil
		}
		return err
	}
	cmd.WaitDelay = 5 * time.Second
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start integration binary: %w", err)
	}

	done := make(chan error, 1)
	go func() {
		done <- cmd.Wait()
		close(done)
	}()
	return done, nil
}

func waitForDepsiloShutdown(done <-chan error) error {
	select {
	case <-done:
		// Cancellation normally surfaces as context.Canceled or a signal exit.
		// Either result is expected after TestMain initiates shutdown.
		return nil
	case <-time.After(10 * time.Second):
		return fmt.Errorf("timed out waiting for integration server shutdown")
	}
}
