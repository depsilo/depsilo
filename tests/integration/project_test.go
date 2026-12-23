//go:build integration

package integration

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"testing"
	"time"
)

type projectPackage struct {
	Ecosystem   string `json:"ecosystem"`
	PackageName string `json:"package_name"`
	Version     string `json:"version"`
}

// A project's records name the package and version that each native client
// installed, whatever the shape of its download path, and the SBOM built from
// them carries the hash of the cached file.
func TestProject_RecordsNameEveryDownload(t *testing.T) {
	mockServer.HandleFunc("/simple/legacy-dist/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<a href="/packages/legacy/legacy-dist-1.3.0.tar.gz">legacy-dist-1.3.0.tar.gz</a>`)
	})
	mockServer.HandleFunc("/extra/wheelhouse/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<a href="/extra-files/wheelhouse-2.1.0%2Bcu121-py3-none-any.whl">wheelhouse-2.1.0+cu121-py3-none-any.whl</a>`)
	})
	mockServer.HandleFunc("/extra-files/", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "FAKE_EXTRA_WHEEL")
	})
	mockServer.HandleFunc("/ubuntu/pool/main/g/gcc/", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "FAKE_LIBSTDCXX")
	})

	created := adminPost(t, depsiloURL+"/api/v1/admin/projects", strings.NewReader(`{"name":"Identity Records"}`))
	var project struct {
		ID    uint   `json:"id"`
		Slug  string `json:"slug"`
		Token string `json:"token"`
	}
	if raw := readBody(t, created); created.StatusCode != http.StatusCreated || json.Unmarshal([]byte(raw), &project) != nil {
		t.Fatalf("create project: status %d, body %s", created.StatusCode, raw)
	}
	base := depsiloURL + "/p/" + project.Slug

	// An extra index names its files by signed references.
	page := readBody(t, httpGet(t, base+"/extra-mock/simple/wheelhouse/"))
	reference := regexp.MustCompile(`/extra-mock(/files/_external/[^"#]+)`).FindStringSubmatch(page)
	if reference == nil {
		t.Fatalf("extra index page names no file: %s", page)
	}

	// Clients follow the links of these documents, so each must keep the
	// project address.
	for path, link := range map[string]string{
		"/crates/config.json":            base + "/crates/api/v1/crates",
		"/composer/packages.json":        base + "/composer/dist/",
		"/nuget/v3/index.json":           base + "/nuget/",
		"/pypi/simple/legacy-dist/":      base + "/pypi/files/",
		"/extra-mock/simple/wheelhouse/": base + "/extra-mock/files/",
		// Without the final slash, both redirect to the page above.
		"/pypi/simple/legacy-dist":      base + "/pypi/files/",
		"/extra-mock/simple/wheelhouse": base + "/extra-mock/files/",
	} {
		response := httpGet(t, base+path)
		assertBodyContains(t, response, link)
		response.Body.Close()
	}

	for _, download := range []struct {
		path string
		want projectPackage
	}{
		{"/crates/api/v1/crates/serde/1.0.0/download", projectPackage{"cargo", "serde", "1.0.0"}},
		{"/composer/dist/test/pkg/1.0.0.0/abc.zip", projectPackage{"composer", "test/pkg", "1.0.0"}},
		{"/v2/library/testimg/manifests/latest", projectPackage{"docker", "library/testimg", "latest"}},
		{"/pypi/files/packages/legacy/legacy-dist-1.3.0.tar.gz", projectPackage{"pypi", "legacy-dist", "1.3.0"}},
		{"/extra-mock" + reference[1], projectPackage{"extra:mock", "wheelhouse", "2.1.0+cu121"}},
		{"/apt/ubuntu/pool/main/g/gcc/libstdc%2B%2B6_12.2.0-14_amd64.deb", projectPackage{"apt", "libstdc++6", "12.2.0-14"}},
		{"/go/github.com/test/mod/@v/v1.0.0.zip", projectPackage{"go", "github.com/test/mod", "v1.0.0"}},
	} {
		t.Run(download.want.Ecosystem+" "+download.want.PackageName, func(t *testing.T) {
			target := base + download.path
			if download.want.Ecosystem == "docker" {
				// Images have no /p/<slug> route; the project token names the project.
				target = depsiloURL + download.path
			}
			request, err := http.NewRequest(http.MethodGet, target, nil)
			if err != nil {
				t.Fatal(err)
			}
			request.Header.Set("Authorization", "Bearer "+project.Token)
			response, err := http.DefaultClient.Do(request)
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			assertStatus(t, response, http.StatusOK)
			_ = readBody(t, response)

			listed := adminGet(t, fmt.Sprintf("%s/api/v1/admin/projects/%d/packages?ecosystem=%s", depsiloURL, project.ID, url.QueryEscape(download.want.Ecosystem)))
			var records struct {
				Items []projectPackage `json:"items"`
			}
			if raw := readBody(t, listed); json.Unmarshal([]byte(raw), &records) != nil {
				t.Fatalf("decode project packages: %s", raw)
			}
			found := false
			for _, item := range records.Items {
				found = found || item == download.want
			}
			if !found {
				t.Fatalf("project packages = %+v, want %+v", records.Items, download.want)
			}
			if download.want.Version == "latest" {
				// A tag moves, so its manifest keeps no recorded hash.
				return
			}
			// The hash is recorded once the file is stored, just after the
			// client has read it.
			deadline := time.Now().Add(5 * time.Second)
			for {
				sbom := readBody(t, adminGet(t, fmt.Sprintf("%s/api/v1/admin/projects/%d/sbom?format=cyclonedx&cra=true&ecosystem=%s", depsiloURL, project.ID, url.QueryEscape(download.want.Ecosystem))))
				if strings.Contains(sbom, `"SHA-256"`) {
					return
				}
				if time.Now().After(deadline) {
					t.Fatalf("SBOM carries no file hash: %s", sbom)
				}
				time.Sleep(50 * time.Millisecond)
			}
		})
	}
}
