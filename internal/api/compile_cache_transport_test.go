package api

import (
	"bufio"
	"bytes"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

// compileCacheEndpoint is one protocol's enabled data-plane route.
type compileCacheEndpoint struct {
	router       *gin.Engine
	artifactPath string
	writeToken   string
	readToken    string
	request      func(method, path, token string, body io.Reader) *httptest.ResponseRecorder
}

// forEachCompileCacheProtocol runs test against the ccache and the sccache
// route: the connection handling is one contract for both.
func forEachCompileCacheProtocol(
	t *testing.T, maxEntryBytes int64, uploadTimeout time.Duration,
	test func(t *testing.T, protocol string, endpoint compileCacheEndpoint),
) {
	t.Run("ccache", func(t *testing.T) {
		fixture := newCCacheFixtureWithTimeout(t, maxEntryBytes, uploadTimeout)
		test(t, "ccache", compileCacheEndpoint{
			router: fixture.router, artifactPath: fixture.flatPath,
			writeToken: fixture.writeToken, readToken: fixture.readToken, request: fixture.request,
		})
	})
	t.Run("sccache", func(t *testing.T) {
		fixture := newSCCacheFixtureWithTimeout(t, maxEntryBytes, uploadTimeout)
		test(t, "sccache", compileCacheEndpoint{
			router: fixture.router, artifactPath: fixture.objectPath,
			writeToken: fixture.writeToken, readToken: fixture.readToken,
			request: func(method, path, token string, body io.Reader) *httptest.ResponseRecorder {
				return fixture.request(method, path, token, body)
			},
		})
	})
}

func TestCompileCacheSlowUploadTimesOutAndReleasesSlot(t *testing.T) {
	forEachCompileCacheProtocol(t, 4, 100*time.Millisecond, func(t *testing.T, protocol string, endpoint compileCacheEndpoint) {
		server := httptest.NewServer(endpoint.router)
		defer server.Close()
		rawRequest := "PUT " + endpoint.artifactPath + " HTTP/1.1\r\n" +
			"Host: cache.test\r\n" +
			"Authorization: Bearer " + endpoint.writeToken + "\r\n" +
			"Content-Length: 4\r\n\r\nx"
		started := time.Now()
		response, responseBody := sendRawHTTP1(t, server.URL, http.MethodPut, rawRequest)
		wantBody := map[string]string{
			"ccache":  "compiler-cache upload timed out\n",
			"sccache": "compiler-cache request timed out\n",
		}[protocol]
		if response.StatusCode != http.StatusRequestTimeout || responseBody != wantBody {
			t.Fatalf("slow PUT = %d %q, want %d %q", response.StatusCode, responseBody, http.StatusRequestTimeout, wantBody)
		}
		if elapsed := time.Since(started); elapsed > 2*time.Second {
			t.Fatalf("slow PUT took %s", elapsed)
		}
		if !response.Close {
			t.Fatal("timed out upload connection was kept alive")
		}

		if response := endpoint.request(http.MethodPut, endpoint.artifactPath, endpoint.writeToken, bytes.NewReader([]byte("four"))); response.Code != http.StatusCreated {
			t.Fatalf("PUT after timeout = %d, body=%s", response.Code, response.Body.String())
		}
	})
}

func TestCompileCacheRejectsUnauthorizedUploadWithoutDrainingBody(t *testing.T) {
	forEachCompileCacheProtocol(t, 4, time.Second, func(t *testing.T, _ string, endpoint compileCacheEndpoint) {
		server := httptest.NewServer(endpoint.router)
		defer server.Close()
		rawRequest := "PUT " + endpoint.artifactPath + " HTTP/1.1\r\n" +
			"Host: cache.test\r\nContent-Length: 1\r\n\r\n"
		started := time.Now()
		response, responseBody := sendRawHTTP1(t, server.URL, http.MethodPut, rawRequest)
		if response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("unauthorized PUT = %d, body=%s", response.StatusCode, responseBody)
		}
		if elapsed := time.Since(started); elapsed > 500*time.Millisecond {
			t.Fatalf("unauthorized PUT waited for its unread body for %s", elapsed)
		}
		if !response.Close {
			t.Fatal("unauthorized upload connection was kept alive")
		}
	})
}

func TestCompileCacheRejectsBodiesOnBodylessMethodsWithoutDraining(t *testing.T) {
	forEachCompileCacheProtocol(t, 4, time.Second, func(t *testing.T, protocol string, endpoint compileCacheEndpoint) {
		server := httptest.NewServer(endpoint.router)
		defer server.Close()
		methods := []string{http.MethodGet, http.MethodHead}
		if protocol == "ccache" {
			methods = append(methods, http.MethodDelete)
		}
		for _, method := range methods {
			t.Run(method, func(t *testing.T) {
				// Make the bodyless method's normal path a success. Without the
				// explicit rejection under test, net/http would otherwise try to
				// drain the missing request byte after writing that success response.
				put := endpoint.request(http.MethodPut, endpoint.artifactPath, endpoint.writeToken, bytes.NewReader([]byte("four")))
				if put.Code != http.StatusCreated && put.Code != http.StatusNoContent {
					t.Fatalf("prepare cache entry = %d, body=%s", put.Code, put.Body.String())
				}
				token := endpoint.readToken
				if method == http.MethodDelete {
					token = endpoint.writeToken
				}
				rawRequest := method + " " + endpoint.artifactPath + " HTTP/1.1\r\n" +
					"Host: cache.test\r\n" +
					"Authorization: Bearer " + token + "\r\n" +
					"Content-Length: 1\r\n\r\n"
				started := time.Now()
				response, _ := sendRawHTTP1(t, server.URL, method, rawRequest)
				if response.StatusCode != http.StatusBadRequest {
					t.Fatalf("%s with body = %d, want %d", method, response.StatusCode, http.StatusBadRequest)
				}
				if elapsed := time.Since(started); elapsed > 500*time.Millisecond {
					t.Fatalf("%s waited for its unread body for %s", method, elapsed)
				}
				if !response.Close {
					t.Fatalf("%s with an unread body kept the connection alive", method)
				}
			})
		}
	})
}

func TestCompileCacheDisabledUploadDoesNotDrainUnreadBody(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Any("/ccache/v1/:namespace/*key", NewCCacheHandler(false, nil, nil).Handle)
	router.Any("/sccache/v1/:namespace/*path", NewSCCacheHandler(false, nil, nil).Handle)
	server := httptest.NewServer(router)
	defer server.Close()
	for _, path := range []string{
		"/ccache/v1/team-a/" + ccacheTestKey,
		"/sccache/v1/team-a/0/1/2/" + sccacheTestKey,
	} {
		t.Run(path, func(t *testing.T) {
			rawRequest := "PUT " + path + " HTTP/1.1\r\nHost: cache.test\r\nContent-Length: 1\r\n\r\n"
			started := time.Now()
			response, responseBody := sendRawHTTP1(t, server.URL, http.MethodPut, rawRequest)
			if response.StatusCode != http.StatusNotFound || responseBody != "" {
				t.Fatalf("disabled PUT = %d body=%q", response.StatusCode, responseBody)
			}
			if elapsed := time.Since(started); elapsed > 500*time.Millisecond {
				t.Fatalf("disabled PUT waited for its unread body for %s", elapsed)
			}
			if !response.Close {
				t.Fatal("disabled upload connection was kept alive")
			}
		})
	}
}

func sendRawHTTP1(t *testing.T, serverURL, method, request string) (*http.Response, string) {
	t.Helper()
	parsed, err := url.Parse(serverURL)
	if err != nil {
		t.Fatal(err)
	}
	connection, err := net.DialTimeout("tcp", parsed.Host, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	if err := connection.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(connection, request); err != nil {
		t.Fatal(err)
	}
	response, err := http.ReadResponse(bufio.NewReader(connection), &http.Request{Method: method})
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return response, string(body)
}
