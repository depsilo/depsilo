//go:build integration

package integration

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

func TestNuGet_ServiceIndex(t *testing.T) {
	resp := httpGet(t, depsiloURL+"/nuget/v3/index.json")
	assertStatus(t, resp, 200)
	body := readBody(t, resp)
	// @id fields under the Upstream's base, and api.nuget.org ones from a
	// verbatim nuget.org index, should be rewritten
	if strings.Contains(body, mockServer.URL()) || strings.Contains(body, "api.nuget.org") {
		t.Errorf("upstream @id not rewritten: %s", body)
	}
	for _, want := range []string{depsiloURL + "/nuget/v3/search", depsiloURL + "/nuget/v3/registration"} {
		if !strings.Contains(body, want) {
			t.Errorf("local URL %s not found in service index: %s", want, body)
		}
	}
}

func TestNuGet_Passthrough(t *testing.T) {
	resp := httpGet(t, depsiloURL+"/nuget/v3/search")
	assertStatus(t, resp, 200)
}

func TestNuGet_QueryIsForwardedAndCachedPerVariant(t *testing.T) {
	const first = "q=Integration%2FOne&skip=10&take=5"
	const second = "q=Integration%2FTwo&skip=0&take=5"
	before := mockServer.RequestCount()
	resp := httpGet(t, depsiloURL+"/nuget/v3/search?"+first)
	assertStatus(t, resp, 200)
	readBody(t, resp)
	resp = httpGet(t, depsiloURL+"/nuget/v3/search?"+second)
	assertStatus(t, resp, 200)
	readBody(t, resp)

	requests := mockServer.Requests()[before:]
	seen := map[string]bool{}
	for _, request := range requests {
		if request.Path == "/v3/search" {
			seen[request.RawQuery] = true
		}
	}
	if !seen[first] || !seen[second] {
		t.Fatalf("NuGet upstream queries = %#v, want both exact variants", seen)
	}

	before = mockServer.RequestCount()
	resp = httpGet(t, depsiloURL+"/nuget/v3/search?"+first)
	assertStatus(t, resp, 200)
	readBody(t, resp)
	if got := mockServer.RequestCount(); got != before {
		t.Fatalf("cached NuGet query contacted upstream: before=%d after=%d", before, got)
	}
}

// A private feed chooses its own package base address. A deny rule must hold
// there as it does on nuget.org, and a package whose address does not name it
// must not be served at all.
func TestNuGet_PackageRulesCoverAPrivateFeed(t *testing.T) {
	const nupkg = "PK\x03\x04FAKE_NUPKG"
	for _, prefix := range []string{"/v3/package/", "/api/v2/package/"} {
		mockServer.HandleFunc(prefix, func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, nupkg)
		})
	}
	created := adminPost(t, depsiloURL+"/api/v1/admin/rules", strings.NewReader(
		`{"ecosystem":"nuget","package_name":"Denied.Package","version":"*","action":"deny","reason":"test"}`))
	if body := readBody(t, created); created.StatusCode != http.StatusCreated && created.StatusCode != http.StatusOK {
		t.Fatalf("create rule: status %d, body %s", created.StatusCode, body)
	}

	for path, want := range map[string]string{
		"/nuget/v3/package/denied.package/1.0.0/denied.package.1.0.0.nupkg":    "PACKAGE_DENIED",
		"/p//nuget/v3/package/denied.package/1.0.0/denied.package.1.0.0.nupkg": "PACKAGE_DENIED",
		"/nuget/api/v2/package/denied.package/1.0.0":                           "PACKAGE_UNIDENTIFIED",
		"/nuget/v3/package/allowed.package/1.0.0/allowed.package.1.0.0.nupkg":  nupkg,
	} {
		response := httpGet(t, depsiloURL+path)
		body := readBody(t, response)
		if !strings.Contains(body, want) || (want == nupkg) != (response.StatusCode == http.StatusOK) {
			t.Errorf("GET %s = %d %q, want %s", path, response.StatusCode, body, want)
		}
	}
}
