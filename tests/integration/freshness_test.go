//go:build integration

package integration

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"depsilo/tests/mock"
)

// metadataTTL is cache.metadata_ttl in the integration configuration.
const metadataTTL = 2 * time.Second

type cachedObject struct {
	Key       string  `json:"key"`
	Freshness string  `json:"freshness"`
	ExpiresAt *string `json:"expires_at"`
}

// cachedObjects lists the Admin cache inventory rows whose key contains search.
func cachedObjects(t *testing.T, search string) []cachedObject {
	t.Helper()
	response := adminGet(t, depsiloURL+"/api/v1/admin/cache?search="+url.QueryEscape(search))
	defer response.Body.Close()
	assertStatus(t, response, http.StatusOK)
	var list struct {
		Items []cachedObject `json:"items"`
	}
	if err := json.NewDecoder(response.Body).Decode(&list); err != nil {
		t.Fatalf("decode cache list: %v", err)
	}
	return list.Items
}

// A versioned artifact never expires: past the metadata TTL it is still served
// from the cache without contacting the upstream, and the inventory says so.
func TestImmutableArtifactNotRefetched(t *testing.T) {
	const upstreamPath = "/org/example/immutable/1.0.0/immutable-1.0.0.jar"
	artifactURL := depsiloURL + "/maven" + upstreamPath
	before := mockRequestCountForPath(upstreamPath)
	if body := readBody(t, httpGet(t, artifactURL)); body != "IMMUTABLE_JAR" {
		t.Fatalf("first fetch = %q", body)
	}
	if got := mockRequestCountForPath(upstreamPath) - before; got != 1 {
		t.Fatalf("first fetch reached the upstream %d times, want 1", got)
	}

	time.Sleep(metadataTTL + 500*time.Millisecond)
	response := httpGet(t, artifactURL)
	assertStatus(t, response, http.StatusOK)
	if body := readBody(t, response); body != "IMMUTABLE_JAR" {
		t.Fatalf("cached fetch = %q", body)
	}
	if got := mockRequestCountForPath(upstreamPath) - before; got != 1 {
		t.Fatalf("an immutable artifact reached the upstream %d times past the metadata TTL, want 1", got)
	}

	objects := cachedObjects(t, "immutable-1.0.0.jar")
	if len(objects) != 1 || objects[0].Freshness != "immutable" || objects[0].ExpiresAt != nil {
		t.Fatalf("inventory = %+v, want one immutable object without expiry", objects)
	}
}

// Expired metadata is revalidated with the stored validator: the upstream
// answers 304, and the client still receives the full cached body.
func TestMetadataConditionalRevalidation(t *testing.T) {
	for _, tc := range []struct {
		name, route, upstreamPath, body string
	}{
		{"maven", "/maven/org/example/test/maven-metadata.xml", "/org/example/test/maven-metadata.xml", mock.MavenMetadataBody},
		{"apt", "/apt/ubuntu/dists/jammy/Release", "/ubuntu/dists/jammy/Release", mock.AptReleaseBody},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if body := readBody(t, httpGet(t, depsiloURL+tc.route)); body != tc.body {
				t.Fatalf("first fetch = %q", body)
			}
			time.Sleep(metadataTTL + 500*time.Millisecond)
			before := len(mockServer.Requests())
			response := httpGet(t, depsiloURL+tc.route)
			assertStatus(t, response, http.StatusOK)
			if body := readBody(t, response); body != tc.body {
				t.Fatalf("revalidated fetch = %q, want the full cached body", body)
			}
			etag := mock.MetadataETag(tc.body)
			conditional := 0
			for _, request := range mockServer.Requests()[before:] {
				if request.Path != tc.upstreamPath {
					continue
				}
				if request.IfNoneMatch != etag {
					t.Fatalf("revalidation sent If-None-Match %q, want %q", request.IfNoneMatch, etag)
				}
				conditional++
			}
			if conditional != 1 {
				t.Fatalf("conditional upstream requests = %d, want 1", conditional)
			}
			suffix := strings.TrimPrefix(tc.upstreamPath, "/")
			found := false
			for _, object := range cachedObjects(t, suffix) {
				if strings.HasSuffix(object.Key, suffix) {
					found = true
					if object.Freshness != "revalidate" || object.ExpiresAt == nil {
						t.Fatalf("inventory row = %+v, want a revalidated object with an expiry", object)
					}
				}
			}
			if !found {
				t.Fatalf("no inventory row ends with %s", suffix)
			}
		})
	}
}

// An index refresh no client waits for is background traffic: it counts in
// the Prometheus background subset and in the Overview's upstream totals.
func TestBackgroundTraffic(t *testing.T) {
	readBody(t, httpGet(t, depsiloURL+"/pypi/simple/testpkg/"))
	// The index row commits just after its body reaches the client.
	var indexes struct {
		Items []struct {
			ID               uint `json:"id"`
			RefreshSupported bool `json:"refresh_supported"`
		} `json:"items"`
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		response := adminGet(t, depsiloURL+"/api/v1/admin/cache/indexes?adapter_type=pypi&search=testpkg")
		raw := readBody(t, response)
		if err := json.Unmarshal([]byte(raw), &indexes); err != nil {
			t.Fatalf("decode index list: %v; body %s", err, raw)
		}
		if len(indexes.Items) > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("no testpkg index was listed: %s", raw)
		}
	}
	if !indexes.Items[0].RefreshSupported {
		t.Fatalf("the testpkg index cannot be refreshed: %+v", indexes.Items)
	}

	const series = `depsilo_upstream_background_response_bytes_total{route="direct"}`
	before := cascadeMetric(t, depsiloURL, series)
	refresh := adminPost(t, fmt.Sprintf("%s/api/v1/admin/cache/indexes/%d/refresh", depsiloURL, indexes.Items[0].ID), nil)
	assertStatus(t, refresh, http.StatusOK)
	_ = readBody(t, refresh)
	if after := cascadeMetric(t, depsiloURL, series); after <= before {
		t.Fatalf("background upstream bytes = %v after a refresh, want more than %v", after, before)
	}

	deadline := time.Now().Add(20 * time.Second)
	for {
		dashboard := adminGet(t, depsiloURL+"/api/v1/admin/dashboard?range=1h")
		var overview struct {
			Window struct {
				UpstreamBytes           int64 `json:"upstream_bytes"`
				BackgroundUpstreamBytes int64 `json:"background_upstream_bytes"`
			} `json:"window"`
		}
		if err := json.Unmarshal([]byte(readBody(t, dashboard)), &overview); err != nil {
			t.Fatalf("decode dashboard: %v", err)
		}
		if overview.Window.BackgroundUpstreamBytes > 0 {
			if overview.Window.UpstreamBytes < overview.Window.BackgroundUpstreamBytes {
				t.Fatalf("upstream bytes %d exclude the background subset %d", overview.Window.UpstreamBytes, overview.Window.BackgroundUpstreamBytes)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the Overview never reported the background refresh")
		}
		time.Sleep(250 * time.Millisecond)
	}
}
