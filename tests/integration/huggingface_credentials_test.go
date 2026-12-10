//go:build integration

package integration

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"depsilo/tests/mock"
)

// The shared harness has a single, untrusted Hugging Face upstream, so this
// file starts an instance with an untrusted mirror and a trusted official
// Hub, as the built-ins are.
func TestHuggingFaceTokensReachOnlyTheTrustedHub(t *testing.T) {
	mirror, official := mock.NewMockUpstream(), mock.NewMockUpstream()
	defer mirror.Close()
	mirror.RegisterHuggingFace()
	official.RegisterHuggingFace()
	gated := func(name string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer hf_user_token" {
				w.Header().Set("X-Error-Code", "GatedRepo")
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = io.WriteString(w, "gated")
				return
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"modelId":"acme/gated","source":%q}`, name)
		}
	}
	for _, path := range []string{"/api/models/acme/gated", "/api/models/acme/gated-later"} {
		mirror.HandleFunc(path, gated("mirror"))
		official.HandleFunc(path, gated("official"))
	}

	nodeURL := startSelectionNode(t, fmt.Sprintf(`
[[huggingface.upstreams]]
name = "hf-mirror"
url = %q
priority = 10
probe_interval = "1s"

[[huggingface.upstreams]]
name = "official"
url = %q
priority = 10
probe_interval = "1s"
forward_credentials = true
`, mirror.URL(), official.URL()))

	get := func(path, token string) (int, string, http.Header) {
		t.Helper()
		request, err := http.NewRequest(http.MethodGet, nodeURL+"/huggingface"+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		if token != "" {
			request.Header.Set("Authorization", "Bearer "+token)
		}
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		body, _ := io.ReadAll(response.Body)
		return response.StatusCode, string(body), response.Header
	}
	officialRequests := func(path string) (anonymous, withToken int) {
		for _, request := range official.Requests() {
			if request.Path != path {
				continue
			}
			if request.Authorization == "" {
				anonymous++
			} else {
				withToken++
			}
		}
		return anonymous, withToken
	}

	// A public model fetched with a token fills the shared cache, and a
	// second, anonymous client gets a hit.
	if status, body, _ := get("/api/models/bert-base-uncased", "hf_user_token"); status != http.StatusOK || !strings.Contains(body, "bert-base-uncased") {
		t.Fatalf("public model with a token = %d %q", status, body)
	}
	time.Sleep(200 * time.Millisecond)
	if status, _, _ := get("/api/models/bert-base-uncased", ""); status != http.StatusOK {
		t.Fatalf("public model without a token = %d", status)
	}
	if anonymous, withToken := officialRequests("/api/models/bert-base-uncased"); anonymous != 1 || withToken != 0 {
		t.Fatalf("official requests for the public model = %d anonymous, %d with the token; want one anonymous fill", anonymous, withToken)
	}

	// A gated model reaches the official Hub with the token and is not cached.
	for range 2 {
		if status, body, _ := get("/api/models/acme/gated", "hf_user_token"); status != http.StatusOK || !strings.Contains(body, `"source":"official"`) {
			t.Fatalf("gated model with a token = %d %q", status, body)
		}
	}
	if _, withToken := officialRequests("/api/models/acme/gated"); withToken != 2 {
		t.Fatalf("official token requests for the gated model = %d, want 2 (never cached)", withToken)
	}

	// With the official Hub stopped, public files still come through the
	// mirror, and a gated model not yet known to need the token gets the
	// mirror's 401 with an explanation.
	official.Close()
	// The official Hub's probes find it down.
	deadline := time.Now().Add(15 * time.Second)
	for officialHealthy := true; officialHealthy; time.Sleep(200 * time.Millisecond) {
		officialHealthy = false
		for _, upstream := range readSelectionStats(t, nodeURL).Upstreams {
			if upstream.Name == "official" && upstream.Healthy {
				officialHealthy = true
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("the stopped official Hub is still healthy")
		}
	}
	if status, body, _ := get("/api/models/bert-base-uncased/tree/main", "hf_user_token"); status != http.StatusOK || !strings.Contains(body, "config.json") {
		t.Fatalf("public tree with the Hub stopped = %d %q", status, body)
	}
	status, body, header := get("/api/models/acme/gated-later", "hf_user_token")
	if status != http.StatusUnauthorized || body != "gated" || !strings.Contains(header.Get("X-Error-Message"), "huggingface.co") {
		t.Fatalf("gated model with the Hub stopped = %d %q (X-Error-Message %q), want the explained 401", status, body, header.Get("X-Error-Message"))
	}

	for _, request := range mirror.Requests() {
		if request.Authorization != "" {
			t.Fatalf("the mirror received Authorization for %s", request.Path)
		}
	}
}
