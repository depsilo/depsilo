package nuget

import (
	"encoding/json"
	"net"
	"net/url"
	"strings"
)

// nugetOrgAPI is the origin of nuget.org's package resources.
var nugetOrgAPI = &url.URL{Scheme: "https", Host: "api.nuget.org"}

// RewriteServiceIndex rewrites the NuGet V3 service index JSON so every
// resource the serving Upstream hosts is reached through Depsilo. An @id
// under upstreamURL, the Upstream's configured base URL including its path,
// becomes baseURL + "/nuget" + the rest of its path, which handlePassthrough
// maps back onto the same Upstream URL.
//
// An @id on https://api.nuget.org that is not under the Upstream base is
// mapped the same way, by its path: an Upstream that serves nuget.org's index
// unchanged, such as a reverse proxy or caching gateway in front of
// api.nuget.org, serves those resources at the same paths, and a client in a
// restricted network cannot reach api.nuget.org itself.
//
// An @id on any other origin is left as it is: Depsilo fetches only paths
// under the Upstream's base, so pointing such a resource at Depsilo would
// break it. nuget.org's search and autocomplete resources live on
// azuresearch-*.nuget.org, and api.nuget.org has no /query or /autocomplete,
// so they stay direct and search keeps working for a client that can reach
// them; package downloads and registrations are on api.nuget.org and go
// through Depsilo.
func RewriteServiceIndex(data []byte, baseURL, upstreamURL string) ([]byte, error) {
	baseURL = strings.TrimRight(baseURL, "/")
	var doc map[string]interface{}
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, err
	}

	resources, ok := doc["resources"].([]interface{})
	if !ok {
		return data, nil
	}

	filtered := make([]interface{}, 0, len(resources))
	for _, res := range resources {
		rMap, ok := res.(map[string]interface{})
		if !ok {
			filtered = append(filtered, res)
			continue
		}
		// Drop RepositorySignatures resources entirely. NuGet clients
		// enforce HTTPS on these (NU1301) which conflicts with Depsilo
		// serving plain HTTP. The resource is optional — when absent the
		// client simply skips repository signature verification, which is
		// the correct behaviour for a caching proxy that doesn't sign.
		if t, ok := rMap["@type"].(string); ok && strings.HasPrefix(t, "RepositorySignatures") {
			continue
		}
		if id, ok := rMap["@id"].(string); ok {
			// e.g. "https://api.nuget.org/v3-flatcontainer/" -> "<base>/nuget/v3-flatcontainer/"
			if path, ok := upstreamPath(upstreamURL, id); ok {
				rMap["@id"] = baseURL + "/nuget" + path
			}
		}
		filtered = append(filtered, res)
	}
	doc["resources"] = filtered

	return json.Marshal(doc)
}

// upstreamPath returns the path below the Upstream's base URL at which the
// Upstream serves a URL that one of its documents names, following the rules
// of RewriteServiceIndex.
func upstreamPath(upstreamURL, id string) (string, bool) {
	if base, err := url.Parse(upstreamURL); err == nil {
		if path, ok := upstreamResourceSuffix(base, id); ok {
			return path, true
		}
	}
	return upstreamResourceSuffix(nugetOrgAPI, id)
}

// upstreamResourceSuffix returns the part of id after the Upstream base URL,
// starting with "/" or empty, when id is on the same origin and under the
// base path. A suffix with dot segments is refused, since a client would
// resolve it out of the /nuget route.
func upstreamResourceSuffix(base *url.URL, id string) (string, bool) {
	if base == nil || base.Host == "" {
		return "", false
	}
	parsed, err := url.Parse(id)
	if err != nil || !parsed.IsAbs() || parsed.Opaque != "" || parsed.User != nil ||
		!strings.EqualFold(parsed.Scheme, base.Scheme) ||
		!strings.EqualFold(nugetHostPort(parsed), nugetHostPort(base)) {
		return "", false
	}
	basePath := strings.TrimSuffix(base.EscapedPath(), "/")
	idPath := parsed.EscapedPath()
	var suffix string
	switch {
	case idPath == basePath:
	case strings.HasPrefix(idPath, basePath+"/"):
		suffix = idPath[len(basePath):]
	default:
		return "", false
	}
	for _, segment := range strings.Split(suffix, "/") {
		if decoded, err := url.PathUnescape(segment); err != nil || decoded == "." || decoded == ".." {
			return "", false
		}
	}
	if parsed.RawQuery != "" || parsed.ForceQuery {
		suffix += "?" + parsed.RawQuery
	}
	if parsed.Fragment != "" {
		suffix += "#" + parsed.EscapedFragment()
	}
	return suffix, true
}

func nugetHostPort(u *url.URL) string {
	port := u.Port()
	if port == "" {
		switch strings.ToLower(u.Scheme) {
		case "http":
			port = "80"
		case "https":
			port = "443"
		}
	}
	return net.JoinHostPort(strings.ToLower(u.Hostname()), port)
}
