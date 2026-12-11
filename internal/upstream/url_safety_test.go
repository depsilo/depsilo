package upstream

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"depsilo/internal/config"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return fn(request)
}

func TestFetchURLRedactsCredentialsFromTransportErrors(t *testing.T) {
	rawURL := "https://example.test/private/token?access_token=hidden#fragment"
	transportErr := errors.New("dial failed for " + rawURL)
	u := &Upstream{
		Name: "private",
		client: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
			return nil, transportErr
		})},
	}

	_, err := u.FetchURL(context.Background(), rawURL)
	if err == nil {
		t.Fatal("credential-bearing transport failure unexpectedly succeeded")
	}
	if !errors.Is(err, transportErr) {
		t.Fatalf("transport cause was not preserved: %v", err)
	}
	if !strings.Contains(err.Error(), "https://example.test") {
		t.Fatalf("safe origin missing from error: %v", err)
	}
	for _, secret := range []string{"/private/token", "access_token", "hidden", "fragment"} {
		if strings.Contains(err.Error(), secret) {
			t.Fatalf("error disclosed %q: %v", secret, err)
		}
	}
}

func TestFetchURLRedactsCredentialsFromStatusErrors(t *testing.T) {
	rawURL := "https://example.test/private/token?access_token=hidden"
	u := &Upstream{
		Name: "private",
		client: &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusBadGateway,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader("unavailable")),
				Request:    request,
			}, nil
		})},
	}

	_, err := u.FetchURL(context.Background(), rawURL)
	if err == nil {
		t.Fatal("upstream status failure unexpectedly succeeded")
	}
	if !strings.Contains(err.Error(), "https://example.test") {
		t.Fatalf("safe origin missing from error: %v", err)
	}
	for _, secret := range []string{"/private/token", "access_token", "hidden"} {
		if strings.Contains(err.Error(), secret) {
			t.Fatalf("error disclosed %q: %v", secret, err)
		}
	}
}

func TestFetchURLRejectsUnsafeTargetBeforeTransport(t *testing.T) {
	var calls int
	u := &Upstream{
		URL: "https://origin.example",
		client: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
			calls++
			return nil, errors.New("transport should not run")
		})},
	}

	for _, rawURL := range []string{
		"https://alice:secret@example.test/private",
		"https://127.0.0.1/private",
		"https://169.254.169.254/latest/meta-data",
		"https://100.100.100.200/latest/meta-data",
		"file:///tmp/private",
	} {
		if _, err := u.FetchURL(context.Background(), rawURL); err == nil {
			t.Errorf("unsafe FetchURL target %q unexpectedly accepted", safeURLOrigin(rawURL))
		}
	}
	if calls != 0 {
		t.Fatalf("transport calls = %d, want 0", calls)
	}
}

func TestFetchURLDoesNotRestoreConfiguredOriginCredentials(t *testing.T) {
	var gotAuthorization string
	var gotUserInfo *url.Userinfo
	u := &Upstream{
		Name: "private",
		URL:  "https://registry-user:registry-password@registry.example/repository/npm",
		client: &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
			gotAuthorization = request.Header.Get("Authorization")
			gotUserInfo = request.URL.User
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader("artifact")),
				Request:    request,
			}, nil
		})},
	}

	result, err := u.FetchURL(
		context.Background(),
		"https://registry.example/repository/npm/fixture/-/fixture.tgz",
	)
	if err != nil {
		t.Fatal(err)
	}
	defer result.Body.Close()
	if gotAuthorization != "" || gotUserInfo != nil {
		t.Fatalf("external artifact request inherited origin credentials: Authorization=%q User=%v", gotAuthorization, gotUserInfo)
	}
}

func TestFetchProvenanceURLRequiresExactSourceIdentity(t *testing.T) {
	var calls int
	u := &Upstream{
		AdapterType: "npm",
		Name:        "private",
		URL:         "https://registry-user:registry-password@registry.example/repository/npm",
		client: &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
			calls++
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader("artifact")),
				Request:    request,
			}, nil
		})},
	}

	_, err := u.FetchProvenanceURL(
		context.Background(),
		"another-source",
		"https://registry.example/repository/npm/fixture/-/fixture.tgz",
	)
	if err == nil || !strings.Contains(err.Error(), "provenance source is unavailable") {
		t.Fatalf("mismatched provenance source error = %v", err)
	}
	if calls != 0 {
		t.Fatalf("mismatched provenance source made %d transport calls, want 0", calls)
	}
}

func TestBuildClientRejectsOriginQueryAndFragment(t *testing.T) {
	for name, origin := range map[string]string{
		"query":    "https://example.test/base?token=secret",
		"fragment": "https://example.test/base#fragment",
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := buildClient("", origin, PoolOptions{}); err == nil {
				t.Errorf("buildClient accepted unusable origin %q", safeURLOrigin(origin))
			}
		})
	}
	if _, err := buildClient("", "https://example.test/base", PoolOptions{}); err != nil {
		t.Fatalf("buildClient rejected base-path origin: %v", err)
	}
}

// A proxy whose password holds an unencoded "/" after digits parses with the
// user name and those digits as its host and port. The pool's log lines,
// which show a proxy as scheme and host, show nothing of such a value.
func TestPoolLogLinesNeverShowAMisreadProxyPassword(t *testing.T) {
	core, logs := observer.New(zap.InfoLevel)
	defer zap.ReplaceGlobals(zap.New(core))()
	if _, err := NewPoolWithOptions([]config.UpstreamConfig{{
		Name: "corp", URL: "https://pypi.example", Priority: 1, ProbeMode: "passive",
		Proxy: "http://svc:2024/x9@proxy.corp:3128",
	}}, PoolOptions{}); err != nil {
		t.Fatal(err)
	}
	if logs.FilterMessage("using proxy").Len() == 0 || logs.FilterMessage("registered upstream").Len() == 0 {
		t.Fatalf("the pool logged neither its proxy nor its upstream: %+v", logs.All())
	}
	for _, entry := range logs.All() {
		text := fmt.Sprint(entry.Message, entry.ContextMap())
		for _, secret := range []string{"svc", "2024", "x9", "proxy.corp"} {
			if strings.Contains(text, secret) {
				t.Errorf("log line shows %q: %s", secret, text)
			}
		}
	}
}
