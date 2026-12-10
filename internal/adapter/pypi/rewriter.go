package pypi

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	stdhtml "html"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"depsilo/internal/digest"
)

const (
	// externalArtifactTokenVersion is the only accepted token format. v3
	// added the sha256 claim; earlier formats are refused.
	externalArtifactTokenVersion = "v3"
	maxArtifactURLLength         = 4096
	maxArtifactFilenameLength    = 512
	maxExternalArtifactTokenLen  = 6400
)

var hrefRe = regexp.MustCompile(`(?i)href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))`)

var errArtifactSchemeDowngrade = errors.New("PyPI artifact URL downgrades an HTTPS index to HTTP")

// RewriteURLs preserves the legacy PyPI behavior: only paths containing
// /packages/ are mapped through the local file route. It deliberately does not
// create external artifact references because it has no signing key.
func RewriteURLs(html string, baseURL string, pathPrefix string) string {
	return rewriteLegacyURLs(html, baseURL, pathPrefix)
}

func rewriteLegacyURLs(html string, baseURL string, pathPrefix string) string {
	baseURL = strings.TrimRight(baseURL, "/")
	return hrefRe.ReplaceAllStringFunc(html, func(match string) string {
		sub := hrefRe.FindStringSubmatch(match)
		href := hrefFromMatch(sub)
		if href == "" {
			return match
		}

		idx := strings.Index(href, "/packages/")
		if idx < 0 {
			idx = strings.Index(href, "packages/")
			if idx < 0 {
				return match
			}
			filePath := "/" + href[idx:]
			return `href="` + baseURL + pathPrefix + `/files` + filePath + `"`
		}

		filePath := href[idx:]
		return `href="` + baseURL + pathPrefix + `/files` + filePath + `"`
	})
}

// rewriteSignedArtifactURLs turns only recognizable Python artifacts declared
// by an upstream project page into authenticated local references. pageURL must
// be the final response URL so relative links retain upstream semantics after
// redirects.
func rewriteSignedArtifactURLs(
	html string,
	baseURL string,
	pathPrefix string,
	pageURL string,
	adapterID string,
	sourceID string,
	signingKey []byte,
) (string, error) {
	if len(signingKey) == 0 {
		return rewriteLegacyURLs(html, baseURL, pathPrefix), nil
	}
	page, err := parseFetchableArtifactURL(pageURL)
	if err != nil {
		return "", fmt.Errorf("invalid PyPI index response URL: %w", err)
	}
	baseURL = strings.TrimRight(baseURL, "/")
	var rewriteErr error

	rewritten := hrefRe.ReplaceAllStringFunc(html, func(match string) string {
		if rewriteErr != nil {
			return match
		}
		sub := hrefRe.FindStringSubmatch(match)
		href := hrefFromMatch(sub)
		if href == "" {
			return match
		}

		reference, parseErr := url.Parse(stdhtml.UnescapeString(href))
		if parseErr != nil {
			return match
		}
		target := page.ResolveReference(reference)
		if !obviousPythonArtifactURL(target) {
			return match
		}
		if page.Scheme == "https" && target.Scheme == "http" {
			rewriteErr = errArtifactSchemeDowngrade
			return match
		}

		fragment := target.EscapedFragment()
		target.Fragment = ""
		target.RawFragment = ""
		if err := validateArtifactTarget(target); err != nil {
			rewriteErr = err
			return match
		}
		filename, filenameErr := artifactFilename(target)
		if filenameErr != nil {
			rewriteErr = filenameErr
			return match
		}
		token, tokenErr := encodeExternalArtifactToken(signingKey, adapterID, externalArtifactClaims{
			Target: target.String(),
			Source: sourceID,
			SHA256: fragmentSHA256(fragment),
		})
		if tokenErr != nil {
			rewriteErr = tokenErr
			return match
		}
		local := baseURL + pathPrefix + "/files/_external/" + token + "/" + url.PathEscape(filename)
		if fragment != "" {
			local += "#" + fragment
		}
		return `href="` + local + `"`
	})
	return rewritten, rewriteErr
}

func hrefFromMatch(groups []string) string {
	for index := 1; index < len(groups); index++ {
		if groups[index] != "" {
			return groups[index]
		}
	}
	return ""
}

func obviousPythonArtifactURL(target *url.URL) bool {
	if target == nil {
		return false
	}
	lower := strings.ToLower(target.Path)
	for _, suffix := range []string{
		".whl", ".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst", ".tgz", ".zip", ".egg",
		".whl.metadata", ".tar.gz.metadata", ".zip.metadata",
	} {
		if strings.HasSuffix(lower, suffix) {
			return true
		}
	}
	return false
}

func parseFetchableArtifactURL(raw string) (*url.URL, error) {
	if len(raw) == 0 || len(raw) > maxArtifactURLLength {
		return nil, errors.New("artifact URL has invalid length")
	}
	target, err := url.Parse(raw)
	if err != nil {
		return nil, errors.New("artifact URL is invalid")
	}
	if err := validateArtifactTarget(target); err != nil {
		return nil, err
	}
	return target, nil
}

func validateArtifactTarget(target *url.URL) error {
	if target == nil || !target.IsAbs() ||
		(target.Scheme != "http" && target.Scheme != "https") || target.Host == "" ||
		target.User != nil || target.Fragment != "" || len(target.String()) > maxArtifactURLLength {
		return errors.New("artifact URL must be an absolute HTTP(S) URL without credentials or fragment")
	}
	return nil
}

func artifactFilename(target *url.URL) (string, error) {
	if target == nil {
		return "", errors.New("artifact filename is invalid")
	}
	escapedPath := target.EscapedPath()
	separator := strings.LastIndex(escapedPath, "/")
	escapedName := escapedPath[separator+1:]
	filename, err := url.PathUnescape(escapedName)
	if err != nil || filename == "" || filename == "." || filename == ".." ||
		len(filename) > maxArtifactFilenameLength || !utf8.ValidString(filename) ||
		strings.ContainsAny(filename, "/\\\x00\r\n") {
		return "", errors.New("artifact filename is invalid")
	}
	for _, character := range filename {
		if unicode.IsControl(character) {
			return "", errors.New("artifact filename is invalid")
		}
	}
	return filename, nil
}

// externalArtifactClaims is the authenticated payload of a PyPI artifact
// reference. Source and UploadTime stay empty for legacy HTML indexes that
// cannot prove release provenance; the quarantine gate fails closed for a
// bound ecosystem when they are missing. SHA256 is the digest the index
// declared for the distribution file, when it declared one.
type externalArtifactClaims struct {
	Target     string `json:"target"`
	Source     string `json:"source,omitempty"`
	UploadTime string `json:"upload_time,omitempty"`
	SHA256     string `json:"sha256,omitempty"`
}

// fragmentSHA256 returns the lowercase SHA-256 a PEP 503 link fragment
// ("sha256=<hex>") declares, or "" for any other fragment.
func fragmentSHA256(fragment string) string {
	value, ok := strings.CutPrefix(fragment, "sha256=")
	if !ok {
		return ""
	}
	return declaredSHA256(value)
}

// declaredSHA256 normalizes a declared hex SHA-256, or returns "" when the
// value is malformed. A malformed declaration is ignored, never enforced.
func declaredSHA256(value string) string {
	d, ok := digest.ParseHex(digest.SHA256, value)
	if !ok {
		return ""
	}
	return d.Hex
}

func encodeExternalArtifactToken(signingKey []byte, adapterID string, claims externalArtifactClaims) (string, error) {
	if len(signingKey) == 0 || adapterID == "" || len(claims.Target) == 0 || len(claims.Target) > maxArtifactURLLength {
		return "", errors.New("invalid external artifact token input")
	}
	if claims.UploadTime != "" {
		if _, err := time.Parse(time.RFC3339, claims.UploadTime); err != nil {
			return "", errors.New("invalid external artifact upload time")
		}
	}
	if claims.SHA256 != "" && declaredSHA256(claims.SHA256) != claims.SHA256 {
		return "", errors.New("invalid external artifact digest")
	}
	payloadJSON, err := json.Marshal(claims)
	if err != nil {
		return "", errors.New("encode external artifact claims")
	}
	payload := base64.RawURLEncoding.EncodeToString(payloadJSON)
	mac := externalArtifactMAC(signingKey, adapterID, externalArtifactTokenVersion, payload)
	token := externalArtifactTokenVersion + "." + payload + "." + base64.RawURLEncoding.EncodeToString(mac)
	if len(token) > maxExternalArtifactTokenLen {
		return "", errors.New("external artifact token is too long")
	}
	return token, nil
}

func decodeExternalArtifactToken(signingKey []byte, adapterID, token string) (externalArtifactClaims, error) {
	if len(signingKey) == 0 || adapterID == "" || len(token) == 0 || len(token) > maxExternalArtifactTokenLen {
		return externalArtifactClaims{}, errors.New("invalid external artifact token")
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[1] == "" || parts[2] == "" {
		return externalArtifactClaims{}, errors.New("invalid external artifact token")
	}
	providedMAC, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(providedMAC) != sha256.Size {
		return externalArtifactClaims{}, errors.New("invalid external artifact token")
	}

	var claims externalArtifactClaims
	switch parts[0] {
	case externalArtifactTokenVersion:
		if !hmac.Equal(providedMAC, externalArtifactMAC(signingKey, adapterID, externalArtifactTokenVersion, parts[1])) {
			return externalArtifactClaims{}, errors.New("invalid external artifact token")
		}
		payload, err := base64.RawURLEncoding.DecodeString(parts[1])
		if err != nil || len(payload) == 0 || len(payload) > maxArtifactURLLength+512 {
			return externalArtifactClaims{}, errors.New("invalid external artifact token")
		}
		if err := json.Unmarshal(payload, &claims); err != nil {
			return externalArtifactClaims{}, errors.New("invalid external artifact token")
		}
		canonical, err := json.Marshal(claims)
		if err != nil || !bytes.Equal(canonical, payload) {
			return externalArtifactClaims{}, errors.New("invalid external artifact token")
		}
		if claims.Target == "" || len(claims.Target) > maxArtifactURLLength {
			return externalArtifactClaims{}, errors.New("invalid external artifact token")
		}
		if claims.UploadTime != "" {
			if _, err := time.Parse(time.RFC3339, claims.UploadTime); err != nil {
				return externalArtifactClaims{}, errors.New("invalid external artifact token")
			}
		}
		if claims.SHA256 != "" && declaredSHA256(claims.SHA256) != claims.SHA256 {
			return externalArtifactClaims{}, errors.New("invalid external artifact token")
		}
	default:
		return externalArtifactClaims{}, errors.New("invalid external artifact token")
	}
	return claims, nil
}

func externalArtifactMAC(signingKey []byte, adapterID, version, encodedPayload string) []byte {
	mac := hmac.New(sha256.New, signingKey)
	_, _ = mac.Write([]byte(version))
	_, _ = mac.Write([]byte{0})
	_, _ = mac.Write([]byte(adapterID))
	_, _ = mac.Write([]byte{0})
	_, _ = mac.Write([]byte(encodedPayload))
	return mac.Sum(nil)
}
