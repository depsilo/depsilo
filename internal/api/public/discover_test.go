package public

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"depsilo/internal/api/contract"
	"depsilo/internal/prompts"
)

func TestDiscoverUsesCanonicalEcosystemRoutes(t *testing.T) {
	router := gin.New()
	router.GET("/api/v1/discover", NewDiscoverHandler([]string{"cargo", "docker", "custom"}).Discover)
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/v1/discover", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var response struct {
		Ecosystems             []contract.DiscoverEcosystem `json:"ecosystems"`
		Endpoints              map[string]string            `json:"endpoints"`
		EndpointAuthentication map[string]string            `json:"endpoint_authentication"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	want := []contract.DiscoverEcosystem{
		{Name: "cargo", Path: "/crates/", Purpose: ecosystemPurposes["cargo"]},
		{Name: "docker", Path: "/v2/", Purpose: ecosystemPurposes["docker"]},
		{Name: "custom", Path: "/custom/", Purpose: "custom"},
	}
	if len(response.Ecosystems) != len(want) {
		t.Fatalf("ecosystems = %#v", response.Ecosystems)
	}
	for index := range want {
		if response.Ecosystems[index] != want[index] {
			t.Fatalf("ecosystem[%d] = %#v, want %#v", index, response.Ecosystems[index], want[index])
		}
	}
	if response.Endpoints["packages"] != "/api/v1/packages" {
		t.Fatalf("packages endpoint = %q", response.Endpoints["packages"])
	}
	for _, endpoint := range []string{"mcp", "packages", "events_stream"} {
		if !strings.Contains(response.EndpointAuthentication[endpoint], "Bearer") {
			t.Fatalf("%s authentication = %q, want Bearer guidance", endpoint, response.EndpointAuthentication[endpoint])
		}
	}
}

func TestDiscoverExplainsHowHuggingFaceTokensAreUsed(t *testing.T) {
	purpose := ecosystemPurposes["huggingface"]
	for _, want := range []string{"public files are cached and shared", "HF_TOKEN is used only toward huggingface.co"} {
		if !strings.Contains(purpose, want) {
			t.Errorf("huggingface purpose %q lacks %q", purpose, want)
		}
	}
}

type discoverCatalog struct {
	SetupRequired *bool             `json:"setup_required"`
	Endpoints     map[string]string `json:"endpoints"`
	AgentSetup    struct {
		Summary string `json:"summary"`
	} `json:"agent_setup"`
}

func serveDiscover(t *testing.T, handler *DiscoverHandler, path string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.GET("/api/v1/discover", handler.Discover)
	router.GET("/api/v1/agent-prompt", handler.AgentPrompt)
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "http://depsilo.example"+path, nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("%s: status = %d, body = %s", path, recorder.Code, recorder.Body.String())
	}
	return recorder
}

func TestDiscoverWithoutSetupStateDescribesAConfiguredService(t *testing.T) {
	var catalog discoverCatalog
	if err := json.Unmarshal(serveDiscover(t, NewDiscoverHandler(nil), "/api/v1/discover").Body.Bytes(), &catalog); err != nil {
		t.Fatal(err)
	}
	if catalog.SetupRequired == nil || *catalog.SetupRequired {
		t.Fatalf("setup_required = %v, want an explicit false", catalog.SetupRequired)
	}
}

func TestAgentPromptConfiguresClientsBeforeSetup(t *testing.T) {
	handler := NewDiscoverHandler([]string{"pypi"})
	handler.SetSetupRequired(func() bool { return true })

	prompt := serveDiscover(t, handler, "/api/v1/agent-prompt").Body.String()
	if !strings.Contains(prompt, "pip config set global.index-url http://depsilo.example/pypi/simple/") {
		t.Fatalf("pending prompt lost its instructions:\n%s", prompt)
	}
	for _, forbidden := range []string{"setup/complete", "X-Depsilo", "depsilo setup"} {
		if strings.Contains(prompt, forbidden) {
			t.Errorf("prompt explains how to run setup (%q):\n%s", forbidden, prompt)
		}
	}
}

// The bootstrap prompt is specific to the instance: it names the ecosystems
// the handler was built with and no others, and asks before anything that
// outlives the project.
func TestAgentPromptListsOnlyTheEcosystemsThisInstanceServes(t *testing.T) {
	prompt := serveDiscover(t, NewDiscoverHandler([]string{"pypi", "npm"}), "/api/v1/agent-prompt").Body.String()
	for _, expected := range []string{
		"PIP_INDEX_URL=http://depsilo.example/pypi/simple/",
		"registry=http://depsilo.example/npm/",
		"omit-lockfile-registry-resolved=true",
		"show the user the exact\nchanges and wait for approval",
	} {
		if !strings.Contains(prompt, expected) {
			t.Errorf("prompt omits %q:\n%s", expected, prompt)
		}
	}
	for _, absent := range []string{"GOPROXY", "/crates/", "/maven/", "/composer/", "HF_ENDPOINT", "registry-mirrors"} {
		if strings.Contains(prompt, absent) {
			t.Errorf("prompt names %q, which this instance does not serve", absent)
		}
	}
}

// An isolated instance serves the projects of its activated dependency sets on
// the PyPI route and nothing else. The catalog says so in a field and in the
// PyPI entry, and the agent prompt is the isolated one.
func TestIsolatedDiscoveryDescribesWhatTheInstanceServes(t *testing.T) {
	handler := NewDiscoverHandler([]string{"pypi"})
	handler.SetIsolated(true)

	var catalog contract.DiscoverResponse
	if err := json.Unmarshal(serveDiscover(t, handler, "/api/v1/discover").Body.Bytes(), &catalog); err != nil {
		t.Fatal(err)
	}
	if !catalog.Offline {
		t.Error("offline = false for an isolated instance")
	}
	want := []contract.DiscoverEcosystem{{Name: "pypi", Path: "/pypi/", Purpose: isolatedPyPIPurpose}}
	if len(catalog.Ecosystems) != 1 || catalog.Ecosystems[0] != want[0] {
		t.Fatalf("ecosystems = %#v, want %#v", catalog.Ecosystems, want)
	}
	for _, expected := range []string{"activated dependency sets", "404"} {
		if !strings.Contains(catalog.Ecosystems[0].Purpose, expected) {
			t.Errorf("PyPI purpose omits %q: %q", expected, catalog.Ecosystems[0].Purpose)
		}
	}
	if !strings.Contains(catalog.AgentSetup.Summary, "isolated mode") || !strings.Contains(catalog.AgentSetup.Summary, "OFFLINE_NO_UPSTREAM") {
		t.Errorf("agent_setup.summary does not describe isolated mode: %q", catalog.AgentSetup.Summary)
	}

	prompt := serveDiscover(t, handler, "/api/v1/agent-prompt").Body.String()
	if want := prompts.BootstrapIsolated("http://depsilo.example", mcpToolNames()); prompt != want {
		t.Fatalf("agent prompt is not the isolated one:\n%s", prompt)
	}

	// A connected instance says it is not isolated.
	var connected contract.DiscoverResponse
	if err := json.Unmarshal(serveDiscover(t, NewDiscoverHandler([]string{"pypi"}), "/api/v1/discover").Body.Bytes(), &connected); err != nil {
		t.Fatal(err)
	}
	if connected.Offline || connected.Ecosystems[0].Purpose != ecosystemPurposes["pypi"] || strings.Contains(connected.AgentSetup.Summary, "isolated") {
		t.Errorf("connected catalog describes isolated mode: %+v", connected)
	}
}

// readme_anchor once pointed at a README heading that no longer exists. It
// has to name a heading of a document that is in this repository.
func TestDiscoverDocumentationAnchorPointsAtAnExistingHeading(t *testing.T) {
	var catalog struct {
		AgentSetup struct {
			Anchor string `json:"readme_anchor"`
		} `json:"agent_setup"`
	}
	if err := json.Unmarshal(serveDiscover(t, NewDiscoverHandler(nil), "/api/v1/discover").Body.Bytes(), &catalog); err != nil {
		t.Fatal(err)
	}
	const prefix = "https://github.com/depsilo/depsilo/blob/master/"
	file, anchor, found := strings.Cut(strings.TrimPrefix(catalog.AgentSetup.Anchor, prefix), "#")
	if !strings.HasPrefix(catalog.AgentSetup.Anchor, prefix) || !found {
		t.Fatalf("readme_anchor = %q, want %s<file>#<heading>", catalog.AgentSetup.Anchor, prefix)
	}
	document, err := os.ReadFile(filepath.Join("..", "..", "..", filepath.FromSlash(file)))
	if err != nil {
		t.Fatalf("readme_anchor names a missing file: %v", err)
	}
	for _, line := range strings.Split(string(document), "\n") {
		heading := strings.TrimLeft(line, "#")
		if heading == line || !strings.HasPrefix(heading, " ") {
			continue
		}
		if strings.ReplaceAll(strings.ToLower(strings.TrimSpace(heading)), " ", "-") == anchor {
			return
		}
	}
	t.Fatalf("%s has no heading for #%s", file, anchor)
}

// Every URL this package writes for a client comes from one rule for the
// request's scheme, so the catalog, the agent prompt and the integration
// prompt cannot disagree about it, and none of them repeats a header value
// that is not a scheme.
func TestRequestOriginTakesOnlyAnHTTPSchemeFromForwardedProto(t *testing.T) {
	gin.SetMode(gin.TestMode)
	discover := NewDiscoverHandler([]string{"npm"})
	router := gin.New()
	router.GET("/api/v1/discover", discover.Discover)
	router.GET("/api/v1/agent-prompt", discover.AgentPrompt)
	router.GET("/api/v1/integration-prompt", NewIntegrationPromptHandler([]string{"npm"}).Get)

	for _, test := range []struct {
		forwarded string
		want      string
	}{
		// requestorigin.Scheme's own test holds the parsing rules; these cases
		// prove every addressed URL takes its scheme from there.
		{forwarded: "https, http", want: "https://depsilo.example.test"},
		{forwarded: "gopher", want: "http://depsilo.example.test"},
	} {
		get := func(path string) string {
			t.Helper()
			request := httptest.NewRequest(http.MethodGet, path, nil)
			request.Host = "depsilo.example.test"
			request.Header.Set("X-Forwarded-Proto", test.forwarded)
			recorder := httptest.NewRecorder()
			router.ServeHTTP(recorder, request)
			if recorder.Code != http.StatusOK {
				t.Fatalf("X-Forwarded-Proto %q: GET %s status = %d, body = %.300s", test.forwarded, path, recorder.Code, recorder.Body.String())
			}
			return recorder.Body.String()
		}

		var catalog struct {
			MCP struct {
				URL string `json:"url"`
			} `json:"mcp"`
		}
		if err := json.Unmarshal([]byte(get("/api/v1/discover")), &catalog); err != nil {
			t.Fatal(err)
		}
		if catalog.MCP.URL != test.want+"/mcp" {
			t.Errorf("X-Forwarded-Proto %q: discover mcp.url = %q, want %s/mcp", test.forwarded, catalog.MCP.URL, test.want)
		}
		for _, path := range []string{"/api/v1/agent-prompt", "/api/v1/integration-prompt?ecosystem=node"} {
			body := get(path)
			if !strings.Contains(body, test.want+"/npm/") {
				t.Errorf("X-Forwarded-Proto %q: GET %s does not address the service as %s", test.forwarded, path, test.want)
			}
		}
	}
}
