package server

import (
	"fmt"
	"io"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	"depsilo/internal/api"
	"depsilo/internal/servetls"
)

type startupSummary struct {
	Version string
	WebURL  string
	// BindHost is the configured listen host as the operator wrote it.
	BindHost       string
	Port           int
	SetupRequired  bool
	BootstrapToken string
	TokenGenerated bool
	// InContainer marks a process running in a container, where the token
	// command must be run through docker exec.
	InContainer bool
	// SetupReopened marks a pending setup that will replace an existing
	// config.toml, as opposed to the first run of a blank instance.
	SetupReopened bool
	// AdminEnvironmentIgnored marks a pending setup that found the headless
	// administrator variables, which do nothing without a configuration file.
	AdminEnvironmentIgnored bool
	// GeneratedAdminUsername and GeneratedAdminPassword describe an
	// administrator this start created with a random password. They are never
	// set for a password the operator supplied.
	GeneratedAdminUsername string
	GeneratedAdminPassword string
	// Blocklist is one line about the known-malicious dataset, printed after
	// the ready checks; empty prints nothing.
	Blocklist string
	// HTTPS is one line about the service's own certificate, printed under
	// the web address; empty without certificate files.
	HTTPS string
}

// httpsStartupLine describes HTTPS for the summary. The names are the ones
// the certificate covers: whether they resolve to this machine is up to DNS.
func httpsStartupLine(status servetls.Status) string {
	switch {
	case !status.Active && status.Problem != servetls.ProblemNone:
		return "HTTPS is off: the certificate files cannot be used: " + status.Detail
	case !status.Active:
		return ""
	case status.Problem == servetls.ProblemExpired:
		return "HTTPS on the same port, but the certificate is not valid now (it ends " + status.NotAfter.Format(time.DateOnly) + ")"
	default:
		return "HTTPS on the same port for " + strings.Join(status.Names, ", ") + ", until " + status.NotAfter.Format(time.DateOnly)
	}
}

// reportInitialAdmin carries the headless administrator outcome into the
// console summary, so neither notice is left only in the structured log.
func (summary *startupSummary) reportInitialAdmin(outcome api.InitialAdminOutcome) {
	summary.AdminEnvironmentIgnored = outcome.EnvironmentIgnored
	summary.GeneratedAdminUsername = outcome.GeneratedUsername
	summary.GeneratedAdminPassword = outcome.GeneratedPassword
}

// runningInContainer reports whether this process runs in a container. Tests
// replace it.
var runningInContainer = api.RunningInContainer

func newStartupSummary(version, bindHost string, port int, setupRequired bool, bootstrapToken string, tokenGenerated bool) startupSummary {
	return startupSummary{
		Version:        version,
		WebURL:         startupWebURL(bindHost, port),
		BindHost:       bindHost,
		Port:           port,
		SetupRequired:  setupRequired,
		BootstrapToken: bootstrapToken,
		TokenGenerated: tokenGenerated,
		InContainer:    runningInContainer(),
	}
}

// listenAddress joins the configured host and port into the address the
// listener binds. The host may be written with or without brackets ("::1" and
// "[::1]" are the same host); an IPv6 host needs them in an address, and
// net.JoinHostPort adds them.
func listenAddress(bindHost string, port int) string {
	host := strings.Trim(strings.TrimSpace(bindHost), "[]")
	return net.JoinHostPort(host, strconv.Itoa(port))
}

func startupWebURL(bindHost string, port int) string {
	host := strings.Trim(strings.TrimSpace(bindHost), "[]")
	ip := net.ParseIP(host)
	if host == "" || ip != nil && ip.IsUnspecified() {
		host = "127.0.0.1"
	}
	return (&url.URL{
		Scheme: "http",
		Host:   net.JoinHostPort(host, fmt.Sprintf("%d", port)),
	}).String()
}

func startupDisplayVersion(version string) string {
	if version == "" {
		return "unknown"
	}
	if version == "dev" || strings.HasPrefix(version, "v") {
		return version
	}
	return "v" + version
}

// writeStartupSummary emits one small, human-readable block in a single write
// so concurrent structured logs cannot split the bootstrap token from its
// instructions. It deliberately sits outside the configured zap level: this is
// first-run console output, not an error or a verbose operational event.
func writeStartupSummary(writer io.Writer, summary startupSummary) error {
	var output strings.Builder
	fmt.Fprintf(&output, "\nDepsilo %s\n\n", startupDisplayVersion(summary.Version))
	output.WriteString("✓ Server ready\n")
	output.WriteString("✓ Database ready\n")
	output.WriteString("✓ Cache ready\n")
	if summary.Blocklist != "" {
		fmt.Fprintf(&output, "  %s\n", summary.Blocklist)
	}
	output.WriteString("\n")
	fmt.Fprintf(&output, "Web UI:\n  %s\n", summary.WebURL)
	if summary.HTTPS != "" {
		fmt.Fprintf(&output, "  %s\n", summary.HTTPS)
	}
	if summary.SetupRequired {
		if summary.SetupReopened {
			output.WriteString("\nSetup reopened:\n")
			output.WriteString("  A configuration file exists, but no administrator can sign in.\n")
			output.WriteString("  Finishing setup replaces config.toml and keeps the previous file beside it as a .bak copy.\n\n")
		} else {
			output.WriteString("\nNo administrator yet:\n")
			output.WriteString("  Package routes already work. Admin needs an administrator first.\n")
			if summary.TokenGenerated && !summary.InContainer && loopbackURL(summary.WebURL) {
				output.WriteString("  Opened on this machine, Admin creates one without the token below.\n")
			}
			output.WriteString("\n")
		}
		if summary.TokenGenerated {
			fmt.Fprintf(&output, "  Bootstrap token: %s\n\n", summary.BootstrapToken)
		} else {
			output.WriteString("  Bootstrap token: configured via DEPSILO_BOOTSTRAP_TOKEN\n\n")
		}
		// The bare command asks 127.0.0.1 on the default port; on any other
		// port it would report a different instance and on a host 127.0.0.1
		// does not reach it finds none, so print the command that reaches
		// this one.
		fmt.Fprintf(&output, "  Retrieve the current bootstrap token: %s\n\n", api.SetupTokenCommand(summary.BindHost, summary.Port, summary.InContainer))
		if summary.AdminEnvironmentIgnored {
			output.WriteString("  DEPSILO_ADMIN_USERNAME and DEPSILO_ADMIN_PASSWORD are ignored: they apply only\n")
			output.WriteString("  when a configuration file exists, so they created no administrator.\n")
			fmt.Fprintf(&output, "  Open %s/admin to finish setup, or see docs/deployment.md#scripted-setup.\n\n", summary.WebURL)
		}
		fmt.Fprintf(&output, "Open %s/admin to create the administrator.\n", summary.WebURL)
	} else if summary.GeneratedAdminPassword != "" {
		output.WriteString("\nInitial administrator:\n")
		fmt.Fprintf(&output, "  Username: %s\n", summary.GeneratedAdminUsername)
		fmt.Fprintf(&output, "  Generated password: %s\n\n", summary.GeneratedAdminPassword)
		output.WriteString("  This password is shown only this once and stays valid until you change it.\n")
		output.WriteString("  Sign in and change it.\n")
	}
	_, err := io.WriteString(writer, output.String())
	return err
}

// loopbackURL reports whether rawURL names a loopback host, so a browser on
// this machine reaches it from a loopback address.
func loopbackURL(rawURL string) bool {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return false
	}
	ip := net.ParseIP(parsed.Hostname())
	return parsed.Hostname() == "localhost" || ip != nil && ip.IsLoopback()
}

func listenerPort(address net.Addr, fallback int) int {
	if tcpAddress, ok := address.(*net.TCPAddr); ok {
		return tcpAddress.Port
	}
	return fallback
}
