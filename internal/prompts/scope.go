package prompts

import (
	"fmt"
	"sort"
	"strings"
)

// EcosystemScope narrows the integration prompt to one ecosystem. The keys
// are Quick Start's ecosystem ids, so Quick Start can ask for the prompt of
// the ecosystem a user is looking at.
type EcosystemScope struct {
	// Name is the ecosystem as users say it, e.g. "Python".
	Name string
	// Routes are this service's routes for the ecosystem.
	Routes []ScopeRoute
}

// ScopeRoute is one route of an EcosystemScope.
type ScopeRoute struct {
	// Adapter names the ecosystem that answers the route, as
	// /api/v1/discover reports it.
	Adapter string
	// Path is appended to the mirror URL; an empty path means the service
	// root.
	Path string
	// Clients are the install tools that read the route.
	Clients []string
}

var ecosystemScopes = map[string]EcosystemScope{
	"python": {Name: "Python", Routes: []ScopeRoute{
		{"pypi", "/pypi/simple/", []string{"pip", "uv", "Poetry", "Pipenv", "PDM"}},
		{"conda", "/conda/", []string{"Conda"}},
	}},
	"node":        {Name: "Node.js", Routes: []ScopeRoute{{"npm", "/npm/", []string{"npm", "pnpm", "Yarn", "Bun"}}}},
	"java":        {Name: "Java", Routes: []ScopeRoute{{"maven", "/maven/", []string{"Maven", "Gradle", "sbt"}}}},
	"rust":        {Name: "Rust", Routes: []ScopeRoute{{"cargo", "/crates/", []string{"Cargo"}}}},
	"go":          {Name: "Go", Routes: []ScopeRoute{{"go", "/go", []string{"go"}}}},
	"container":   {Name: "Container", Routes: []ScopeRoute{{"docker", "", []string{"Docker", "containerd", "Podman"}}}},
	"kubernetes":  {Name: "Kubernetes", Routes: []ScopeRoute{{"helm", "/helm/", []string{"Helm"}}}},
	"ruby":        {Name: "Ruby", Routes: []ScopeRoute{{"rubygems", "/rubygems/", []string{"gem", "Bundler"}}}},
	"dotnet":      {Name: ".NET", Routes: []ScopeRoute{{"nuget", "/nuget/v3/index.json", []string{"dotnet CLI", "NuGet"}}}},
	"debian":      {Name: "Debian / Ubuntu", Routes: []ScopeRoute{{"apt", "/apt/<distro>", []string{"apt"}}}},
	"alpine":      {Name: "Alpine", Routes: []ScopeRoute{{"alpine", "/alpine/<version>/<repo>", []string{"apk"}}}},
	"php":         {Name: "PHP", Routes: []ScopeRoute{{"composer", "/composer/", []string{"Composer"}}}},
	"r":           {Name: "R", Routes: []ScopeRoute{{"cran", "/cran/", []string{"R"}}}},
	"huggingface": {Name: "Hugging Face", Routes: []ScopeRoute{{"huggingface", "/huggingface/", []string{"hf", "transformers"}}}},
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
// an unknown one reports ok=false. It does not know what the instance
// serves, so it covers every ecosystem; "depsilo prompt" renders it.
func IntegrationFor(baseURL, ecosystem string) (string, bool) {
	return integrationFor(baseURL, ecosystem, func(ScopeRoute) bool { return true })
}

// ServedIntegrationFor renders IntegrationFor's prompt for an instance that
// serves the ecosystems in served, by adapter name, as /api/v1/discover
// reports them. Every other ecosystem's route answers 404
// ECOSYSTEM_NOT_SERVED, so the unscoped prompt names those ecosystems ahead
// of every other section and tells the agent to leave them alone. A scope
// the instance does not serve tells the agent to change nothing, and one it
// serves in part names the route it does not serve.
func ServedIntegrationFor(baseURL, ecosystem string, served []string) (string, bool) {
	serves := make(map[string]bool, len(served))
	for _, name := range served {
		serves[name] = true
	}
	return integrationFor(baseURL, ecosystem, func(route ScopeRoute) bool { return serves[route.Adapter] })
}

// integrationFor renders the prompt of an instance that answers the routes
// served reports true for.
func integrationFor(baseURL, ecosystem string, served func(ScopeRoute) bool) (string, bool) {
	baseURL = strings.TrimRight(baseURL, "/")
	body := Integration(baseURL)
	if ecosystem == "" {
		if section := notServedSection(served); section != "" {
			body = insertBeforeFirstSection(body, section)
		}
		return body, true
	}
	scope, ok := ecosystemScopes[ecosystem]
	if !ok {
		return "", false
	}
	return insertBeforeFirstSection(body, scope.section(baseURL, served)), true
}

// section renders the scope section: what the run covers and this service's
// addresses for it. A route the instance does not serve is named instead of
// given, and a scope it serves no route of leaves the agent nothing to do.
func (scope EcosystemScope) section(baseURL string, served func(ScopeRoute) bool) string {
	var clients, addresses, notServed []string
	for _, route := range scope.Routes {
		if !served(route) {
			notServed = append(notServed, route.Clients...)
			continue
		}
		clients = append(clients, route.Clients...)
		addresses = append(addresses, "`"+baseURL+route.Path+"`")
	}
	heading := "## Scope — " + scope.Name + " only\n\n"
	if len(clients) == 0 {
		return heading + fmt.Sprintf("This run covers **%[1]s** dependency installation only (%[2]s), and this instance does not serve %[1]s: its routes answer 404 `ECOSYSTEM_NOT_SERVED`. "+
			"Change no file. Tell the user that an administrator of this instance has to enable %[1]s first, and stop.\n\n",
			scope.Name, strings.Join(notServed, ", "))
	}
	text := heading + fmt.Sprintf("This run covers **%[1]s** dependency installation only (%[2]s). This service's %[1]s address is %[3]s.\n\n",
		scope.Name, strings.Join(clients, ", "), strings.Join(addresses, " and "))
	if len(notServed) > 0 {
		text += fmt.Sprintf("This instance does not serve %[1]s: its route answers 404 `ECOSYSTEM_NOT_SERVED`. Leave the %[1]s configuration as it is and name it in your report.\n\n",
			strings.Join(notServed, ", "))
	}
	return text + "Leave every other ecosystem's configuration exactly as it is, even where the sections below describe it. If you notice other ecosystems, list them in your report instead of wiring them.\n\n"
}

// notServedSection names the ecosystems whose routes the instance does not
// serve, or returns "" when it serves them all.
func notServedSection(served func(ScopeRoute) bool) string {
	var names []string
	for _, id := range Ecosystems() {
		scope := ecosystemScopes[id]
		var clients []string
		servesAny := false
		for _, route := range scope.Routes {
			if served(route) {
				servesAny = true
			} else {
				clients = append(clients, route.Clients...)
			}
		}
		switch {
		case len(clients) == 0:
		case servesAny:
			names = append(names, strings.Join(clients, ", "))
		default:
			names = append(names, scope.Name+" ("+strings.Join(clients, ", ")+")")
		}
	}
	if len(names) == 0 {
		return ""
	}
	return "## Ecosystems this instance does not serve\n\n" +
		"This instance does not serve " + joinOr(names) + ": their routes answer 404 `ECOSYSTEM_NOT_SERVED`. " +
		"Leave their configuration exactly as it is, even where the sections below describe it, and list them in your report so the user can ask an administrator of this instance to enable them.\n\n"
}

// joinOr joins items as an English list: "a", "a or b", "a, b or c".
func joinOr(items []string) string {
	if len(items) < 2 {
		return strings.Join(items, "")
	}
	return strings.Join(items[:len(items)-1], ", ") + " or " + items[len(items)-1]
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
