package cli

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"

	"depsilo/internal/config"
)

func runSetup(args []string) int {
	if len(args) == 0 {
		printSetupHelp(os.Stderr)
		return 1
	}
	if args[0] == "--help" || args[0] == "-h" {
		printSetupHelp(os.Stdout)
		return 0
	}
	if args[0] != "token" {
		fmt.Fprintln(os.Stderr, "Error: expected 'depsilo setup token'; use --help for usage")
		return 1
	}
	flags := flag.NewFlagSet("depsilo setup token", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	flags.Usage = func() { printSetupHelp(os.Stderr) }
	var configPath string
	flags.StringVar(&configPath, "config", "", "Path to the running instance's config.toml")
	flags.StringVar(&configPath, "c", "", "Path to the running instance's config.toml")
	// The same flags as `depsilo serve`: after `serve --port N` the instance
	// listens where neither config.toml nor the environment of this shell
	// says, and asking the configured port can reach a different instance.
	var port int
	var host string
	flags.IntVar(&port, "port", 0, "Listen port of the running instance")
	flags.IntVar(&port, "p", 0, "Listen port of the running instance")
	flags.StringVar(&host, "host", "", "Listen host of the running instance")
	if err := flags.Parse(args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 1
	}
	if flags.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "Error: setup token does not accept positional arguments")
		return 1
	}
	if port < 0 || port > 65535 {
		fmt.Fprintf(os.Stderr, "Error: --port out of range: %d (want 1-65535)\n", port)
		return 1
	}
	configFlagSet := false
	flags.Visit(func(f *flag.Flag) { configFlagSet = configFlagSet || f.Name == "config" || f.Name == "c" })
	if configFlagSet {
		if strings.TrimSpace(configPath) == "" {
			fmt.Fprintln(os.Stderr, "Error: --config requires a non-empty path")
			return 1
		}
		previous, present := os.LookupEnv("DEPSILO_CONFIG")
		if err := os.Setenv("DEPSILO_CONFIG", configPath); err != nil {
			fmt.Fprintln(os.Stderr, "Error: cannot select the local configuration")
			return 1
		}
		defer func() {
			if present {
				_ = os.Setenv("DEPSILO_CONFIG", previous)
			} else {
				_ = os.Unsetenv("DEPSILO_CONFIG")
			}
		}()
	}

	// This command must work before config.toml or jwt.key exists and must
	// never initialize or rotate the running instance's signing identity.
	cfg, err := config.LoadForRestore()
	if err != nil {
		fmt.Fprintln(os.Stderr, "Error: cannot load local configuration; check --config or DEPSILO_CONFIG")
		return 1
	}
	if port > 0 {
		cfg.Server.Port = port
	}
	if host != "" {
		cfg.Server.Host = host
	}
	// Use the configured listener, just like daemon readiness. DEPSILO_URL
	// intentionally has no effect: token retrieval belongs to local state,
	// and a different remote instance cannot validate that state's lifecycle.
	statusURL := strings.TrimSuffix(daemonReadinessURL(cfg.Server.Host, cfg.Server.Port), "/ready") + "/api/v1/setup/status"
	if err := checkSetupPending(statusURL); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		return 1
	}
	token, err := config.ReadBootstrapToken(cfg.ConfigPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", bootstrapTokenReadError(statusURL, cfg.ConfigPath, err))
		return 1
	}
	fmt.Fprintln(os.Stdout, token)
	return 0
}

// bootstrapTokenReadError explains why the token of an instance that still
// needs setup could not be read. The server publishes its token, generated or
// set through DEPSILO_BOOTSTRAP_TOKEN, before it serves, so a missing file
// means that this command resolved another state directory than the
// instance: another user, HOME or configuration.
func bootstrapTokenReadError(statusURL, configPath string, err error) error {
	path, pathErr := config.BootstrapTokenPath(configPath)
	if pathErr != nil {
		path = "data/secrets/bootstrap.token"
	}
	switch {
	case errors.Is(err, os.ErrNotExist):
		return fmt.Errorf("the Depsilo at %s still needs setup, but no bootstrap token was found at %s; run this command as the user Depsilo runs as, with its configuration (--config PATH or DEPSILO_CONFIG), or restart Depsilo to publish the token again", statusURL, path)
	case errors.Is(err, os.ErrPermission):
		return fmt.Errorf("cannot read the bootstrap token at %s: permission denied; run this command as the user Depsilo runs as", path)
	default:
		return fmt.Errorf("cannot read the current bootstrap token at %s; run this command as the user Depsilo runs as, with its configuration, or restart Depsilo to publish the token again", path)
	}
}

func printSetupHelp(w io.Writer) {
	fmt.Fprintln(w, `Usage:
    depsilo setup token [--config PATH] [--port N] [--host H]

Print the bootstrap token for the running local instance's initial setup.
Run as the service user, with the same config path and listener as the
running instance.

Flags:
    --config, -c PATH    Path to the running instance's config.toml
    --port, -p N         Listen port of the running instance; pass it when the
                         instance was started with "depsilo serve --port N"
    --host H             Listen host of the running instance

Without --port and --host the listener comes from config.toml,
DEPSILO_SERVER_PORT and DEPSILO_SERVER_HOST (default 127.0.0.1:23333).
DEPSILO_URL is ignored: the token belongs to this machine's local state.

In Docker:         docker exec <container> depsilo setup token
In Docker Compose: docker compose exec depsilo depsilo setup token
The token is not the JWT signing key and is unavailable after setup completes.`)
}

// checkSetupPending asks the running instance whether initial setup is still
// pending, so that a token file a stopped or configured instance left behind
// is never printed. The answer's token_required is not consulted: it is
// about this request only, and the instance may let a request like it, from
// loopback, complete setup without the token, while a browser that comes
// through a container's published port or from another machine still needs
// the token this command prints.
func checkSetupPending(statusURL string) error {
	client := newDaemonReadinessClient()
	// Do not attach a stored administrator credential, follow a redirect, or
	// echo an untrusted response body into a terminal that will display a secret.
	client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	response, err := client.Get(statusURL)
	if err != nil {
		return fmt.Errorf("cannot contact the local Depsilo server at %s; start the service, or select its listener with --port and --host or its config path", statusURL)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("local Depsilo setup status returned HTTP %d; no token was read", response.StatusCode)
	}
	var status struct {
		NeedsSetup *bool `json:"needs_setup"`
	}
	decoder := json.NewDecoder(io.LimitReader(response.Body, 4096))
	if err := decoder.Decode(&status); err != nil || status.NeedsSetup == nil {
		return errors.New("local Depsilo returned an invalid setup status; no token was read")
	}
	if !*status.NeedsSetup {
		return fmt.Errorf("initial setup is already complete on the Depsilo at %s, so it has no bootstrap token; sign in to Admin instead (use --port and --host to ask a different local listener)", statusURL)
	}
	return nil
}
