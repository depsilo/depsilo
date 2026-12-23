package docker

import (
	"context"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"depsilo/internal/config"
	"depsilo/internal/egress"
	"depsilo/internal/packagepolicy"
	"go.uber.org/zap"
)

// Registry holds runtime state for a configured registry.
type Registry struct {
	Name     string
	URL      string // e.g. "https://registry-1.docker.io"
	Username string
	Password string
	Client   *http.Client
}

// Resolver maps registry domains to Registry configs.
type Resolver struct {
	registries map[string]*Registry // name → Registry
	domainMap  map[string]string    // domain → registry name
	defaultReg string               // default registry name
}

// NewResolver builds one HTTP client per configured registry. A registry
// without its own proxy follows policy's default proxy, as a package Upstream
// does, except that the hosts whose answers are private or loopback are
// dialed directly, and a registry that no proxy carries follows policy's
// allow_fake_ip.
func NewResolver(cfg config.DockerConfig, policy egress.Policy) *Resolver {
	return newResolver(cfg, policy, systemNetwork{net.DefaultResolver}, nil)
}

// newResolver builds the registry clients, which resolve hosts and list this
// machine's interface addresses with lookup and connect with dialContext, or
// with a net.Dialer when dialContext is nil.
func newResolver(
	cfg config.DockerConfig,
	policy egress.Policy,
	lookup hostNetwork,
	dialContext func(context.Context, string, string) (net.Conn, error),
) *Resolver {
	if dialContext == nil {
		dialContext = (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	}
	r := &Resolver{
		registries: make(map[string]*Registry),
		domainMap:  make(map[string]string),
		defaultReg: "",
	}

	for _, rc := range cfg.Registries {
		route := registryEgressFor(rc, policy)
		client, clientErr := buildRegistryClient(rc.Name, rc.URL, route, lookup, dialContext)
		if clientErr != nil {
			zap.L().Error("docker: invalid registry HTTP configuration", zap.String("registry", rc.Name), zap.Error(clientErr))
			client = &http.Client{Transport: errorRoundTripper{err: clientErr}}
		} else {
			logRegistryEgress(rc.Name, route.route, route.proxy)
		}

		reg := &Registry{
			Name:     rc.Name,
			URL:      strings.TrimRight(rc.URL, "/"),
			Username: rc.Username,
			Password: rc.Password,
			Client:   client,
		}
		r.registries[rc.Name] = reg

		if u, err := url.Parse(rc.URL); err == nil {
			domain := u.Host
			r.domainMap[domain] = rc.Name
			if host := u.Hostname(); host != domain {
				r.domainMap[host] = rc.Name
			}
		}
	}

	// Resolve default registry
	if cfg.DefaultRegistry != "" {
		for _, reg := range r.registries {
			if reg.Name == cfg.DefaultRegistry {
				r.defaultReg = reg.Name
				break
			}
		}
		if r.defaultReg == "" {
			if name, ok := r.domainMap[cfg.DefaultRegistry]; ok {
				r.defaultReg = name
			}
		}
		if r.defaultReg == "" && len(cfg.Registries) > 0 {
			r.defaultReg = cfg.Registries[0].Name
		}
	} else if len(cfg.Registries) > 0 {
		r.defaultReg = cfg.Registries[0].Name
	}

	// Add common Docker Hub aliases
	if name, ok := r.domainMap["registry-1.docker.io"]; ok {
		r.domainMap["docker.io"] = name
		r.domainMap["index.docker.io"] = name
	}

	// Log warnings for default registry resolution
	if cfg.DefaultRegistry != "" && r.defaultReg == "" {
		zap.L().Warn("docker: configured default_registry not found, no default set",
			zap.String("default_registry", cfg.DefaultRegistry),
		)
	} else if cfg.DefaultRegistry != "" && r.defaultReg != cfg.DefaultRegistry {
		zap.L().Info("docker: default_registry resolved",
			zap.String("configured", cfg.DefaultRegistry),
			zap.String("resolved_to", r.defaultReg),
		)
	}

	return r
}

// tagReference and digestReference are the two forms of a manifest reference in
// the OCI distribution specification.
var (
	tagReference    = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$`)
	digestReference = regexp.MustCompile(`^(sha256:[0-9a-f]{64}|sha512:[0-9a-f]{128})$`)
)

func isDigest(reference string) bool { return digestReference.MatchString(reference) }

// validImageName reports whether name is a repository name. A name with a dot
// segment or an escape would be another repository to the registry than to
// policy.
func validImageName(name string) bool {
	dialect, err := packagepolicy.DialectFor("docker")
	if err != nil {
		return false
	}
	_, err = dialect.NormalizePackageName(name)
	return err == nil
}

// Resolve parses a request path and returns the target registry, image name,
// and endpoint: manifests/<tag or digest>, blobs/<digest> or tags/list. The
// endpoint is the end of the path, because a component of the image name may
// itself be called "manifests" or "blobs". A path of another form, or with a
// malformed name or reference, resolves to nothing.
func (r *Resolver) Resolve(path string) (reg *Registry, imageName string, endpoint string) {
	parts := strings.SplitN(path, "/", -1)
	if len(parts) < 3 {
		return nil, "", ""
	}

	endpointIdx := len(parts) - 2
	reference := parts[len(parts)-1]
	switch parts[endpointIdx] {
	case "manifests":
		if !tagReference.MatchString(reference) && !isDigest(reference) {
			return nil, "", ""
		}
	case "blobs":
		if !isDigest(reference) {
			return nil, "", ""
		}
	case "tags":
		if reference != "list" {
			return nil, "", ""
		}
	default:
		return nil, "", ""
	}

	firstPart := parts[0]
	endpoint = strings.Join(parts[endpointIdx:], "/")

	if strings.ContainsAny(firstPart, ".:") {
		regName, ok := r.domainMap[firstPart]
		if ok {
			reg = r.registries[regName]
			imageName = strings.Join(parts[1:endpointIdx], "/")
			if !validImageName(imageName) {
				return nil, "", ""
			}
			return reg, imageName, endpoint
		}
		zap.L().Info("docker: unregistered domain in path, using default registry",
			zap.String("domain", firstPart),
			zap.String("default", r.defaultReg),
		)
	}

	if r.defaultReg != "" {
		reg = r.registries[r.defaultReg]
	}
	imageName = strings.Join(parts[0:endpointIdx], "/")
	if !validImageName(imageName) {
		return nil, "", ""
	}
	return reg, imageName, endpoint
}

func (r *Resolver) Default() *Registry {
	if r.defaultReg == "" {
		return nil
	}
	return r.registries[r.defaultReg]
}
