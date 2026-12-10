package prompts

import (
	"fmt"
	"sort"
	"strings"
)

// EcosystemScope narrows the integration prompt to one ecosystem. The keys
// are the Portal's ecosystem ids, so the Portal can ask for the prompt of the
// ecosystem a user is looking at.
type EcosystemScope struct {
	// Name is the ecosystem as users say it, e.g. "Python".
	Name string
	// Clients are the install tools this scope covers.
	Clients []string
	// Paths are this service's routes for the ecosystem, appended to the
	// mirror URL; an empty path means the service root.
	Paths []string
}

var ecosystemScopes = map[string]EcosystemScope{
	"python":      {Name: "Python", Clients: []string{"pip", "uv", "Poetry", "Pipenv", "PDM", "Conda"}, Paths: []string{"/pypi/simple/", "/conda/"}},
	"node":        {Name: "Node.js", Clients: []string{"npm", "pnpm", "Yarn", "Bun"}, Paths: []string{"/npm/"}},
	"java":        {Name: "Java", Clients: []string{"Maven", "Gradle", "sbt"}, Paths: []string{"/maven/"}},
	"rust":        {Name: "Rust", Clients: []string{"Cargo"}, Paths: []string{"/crates/"}},
	"go":          {Name: "Go", Clients: []string{"go"}, Paths: []string{"/go"}},
	"container":   {Name: "Container", Clients: []string{"Docker", "containerd", "Podman"}, Paths: []string{""}},
	"kubernetes":  {Name: "Kubernetes", Clients: []string{"Helm"}, Paths: []string{"/helm/"}},
	"ruby":        {Name: "Ruby", Clients: []string{"gem", "Bundler"}, Paths: []string{"/rubygems/"}},
	"dotnet":      {Name: ".NET", Clients: []string{"dotnet CLI", "NuGet"}, Paths: []string{"/nuget/v3/index.json"}},
	"debian":      {Name: "Debian / Ubuntu", Clients: []string{"apt"}, Paths: []string{"/apt/<distro>"}},
	"alpine":      {Name: "Alpine", Clients: []string{"apk"}, Paths: []string{"/alpine/<version>/<repo>"}},
	"php":         {Name: "PHP", Clients: []string{"Composer"}, Paths: []string{"/composer/"}},
	"r":           {Name: "R", Clients: []string{"R"}, Paths: []string{"/cran/"}},
	"huggingface": {Name: "Hugging Face", Clients: []string{"hf", "transformers"}, Paths: []string{"/huggingface/"}},
}

// Ecosystems lists the ids IntegrationFor accepts, sorted.
func Ecosystems() []string {
	ids := make([]string, 0, len(ecosystemScopes))
	for id := range ecosystemScopes {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// IntegrationFor renders the integration prompt for one ecosystem: the full
// prompt with a scope section after its opening paragraph that limits the
// agent to that ecosystem. An empty ecosystem returns the unscoped prompt;
// an unknown one reports ok=false.
func IntegrationFor(baseURL, ecosystem string) (string, bool) {
	if ecosystem == "" {
		return Integration(baseURL), true
	}
	scope, ok := ecosystemScopes[ecosystem]
	if !ok {
		return "", false
	}
	baseURL = strings.TrimRight(baseURL, "/")
	body := Integration(baseURL)

	addresses := make([]string, len(scope.Paths))
	for i, path := range scope.Paths {
		addresses[i] = "`" + baseURL + path + "`"
	}
	section := fmt.Sprintf(`## Scope — %[1]s only

This run covers **%[1]s** dependency installation only (%[2]s). This service's %[1]s address is %[3]s.

Leave every other ecosystem's configuration exactly as it is, even where the sections below describe it. If you notice other ecosystems, list them in your report instead of wiring them.

`, scope.Name, strings.Join(scope.Clients, ", "), strings.Join(addresses, " and "))

	return insertBeforeFirstSection(body, section), true
}

// IsolatedIntegrationFor renders IntegrationFor's prompt for an instance in
// isolated mode. Such an instance serves the Python packages of its active
// dependency sets and nothing else, so a section ahead of every other one,
// a scope included, limits the agent to the clients of /pypi/simple/.
func IsolatedIntegrationFor(baseURL, ecosystem string) (string, bool) {
	body, ok := IntegrationFor(baseURL, ecosystem)
	if !ok {
		return "", false
	}
	section := fmt.Sprintf("## This instance runs in isolated mode\n\n"+
		"It serves Python packages only, from the dependency sets its operator activated, at `%s/pypi/simple/`, and contacts no public registry. "+
		"Wire only the clients that read that index: pip, uv, Poetry, PDM and Pipenv. "+
		"A project outside the active sets answers 404, and every other ecosystem's route, Conda's included, answers 503 `OFFLINE_NO_UPSTREAM`. "+
		"List every other ecosystem in your report instead of wiring it, and tell the user which dependencies the instance cannot provide instead of adding another index or registry.\n\n",
		strings.TrimRight(baseURL, "/"))
	return insertBeforeFirstSection(body, section), true
}

// insertBeforeFirstSection puts section after the prompt's opening paragraphs,
// ahead of its first "## " heading, so the agent reads it before any
// per-ecosystem instruction.
func insertBeforeFirstSection(body, section string) string {
	if i := strings.Index(body, "\n## "); i != -1 {
		return body[:i+1] + section + body[i+1:]
	}
	return section + body
}
