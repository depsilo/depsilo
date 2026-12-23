package adapter

import (
	"net/url"
	"strings"
	"testing"
)

func TestUpstreamPathReachesTheUpstreamAsJudged(t *testing.T) {
	for path, want := range map[string]string{
		"a/b-1.0.zip":                 "/a/b-1.0.zip",
		"/a/b":                        "/a/b",
		"//a":                         "//a",
		"%69/a?b#c;d":                 "/%2569/a%3Fb%23c%3Bd",
		"a; /b":                       "/a%3B%20/b",
		"a;\"^/b":                     "/a%3B%22%5E/b",
		"a;é":                         "/a%3B%C3%A9",
		"github.com/!azure/x+y~z":     "/github.com/!azure/x+y~z",
		"a%21 b":                      "/a%2521%20b",
		"p/x$hash.json (1)*'[2]@v&=,": "/p/x$hash.json%20(1)*'[2]@v&=,",
	} {
		got := UpstreamPath(path)
		if got != want {
			t.Errorf("UpstreamPath(%q) = %q, want %q", path, got, want)
		}
		if decoded, err := url.PathUnescape(got); err != nil || strings.TrimPrefix(decoded, "/") != strings.TrimPrefix(path, "/") {
			t.Errorf("UpstreamPath(%q) decodes to %q, %v", path, decoded, err)
		}
	}
}
