package ecosystem

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"depsilo/internal/packagepolicy"
)

// ecosystemCatalogTS is the frontend's copy of the catalog: the ecosystem ids
// and the capabilities its filters and forms need.
var ecosystemCatalogTS = filepath.Join("..", "..", "web", "src", "lib", "generated", "ecosystemCatalog.ts")

func TestFrontendCatalogIsGeneratedFromTheCatalog(t *testing.T) {
	checkGenerated(t, ecosystemCatalogTS, renderEcosystemCatalogTS(t))
}

func renderEcosystemCatalogTS(t *testing.T) string {
	t.Helper()
	type entry struct {
		ID             string  `json:"id"`
		Advisories     bool    `json:"advisories"`
		RuleCapability *string `json:"ruleCapability"`
	}
	entries := make([]entry, 0, len(All()))
	for _, definition := range All() {
		entries = append(entries, entry{
			ID:             definition.Name,
			Advisories:     definition.OSVName != "",
			RuleCapability: frontendRuleCapability(t, definition),
		})
	}
	maliciousIDs := make([]string, 0, len(MaliciousDatasetDefinitions()))
	for _, definition := range MaliciousDatasetDefinitions() {
		maliciousIDs = append(maliciousIDs, definition.Name)
	}
	return "// Code generated from internal/ecosystem/catalog.go and\n" +
		"// internal/packagepolicy/capability.go by make generate. DO NOT EDIT.\n\n" +
		"export const ecosystemCatalog = " + marshalTS(t, entries) + " as const\n\n" +
		"export type CatalogEcosystemId = (typeof ecosystemCatalog)[number]['id']\n\n" +
		"export const maliciousDatasetIds = " + marshalTS(t, maliciousIDs) + " as const\n"
}

// frontendRuleCapability returns nil without RuleEnforcement: packagepolicy
// also names a capability for ecosystems whose requests rules never see.
func frontendRuleCapability(t *testing.T, definition Definition) *string {
	t.Helper()
	if !definition.RuleEnforcement {
		return nil
	}
	capability, err := packagepolicy.VersionCapabilityFor(definition.Name)
	if err != nil {
		t.Fatal(err)
	}
	names := map[packagepolicy.PolicyVersionCapability]string{
		packagepolicy.PolicyVersionsPackageOnly: "package-only",
		packagepolicy.PolicyVersionsExactOnly:   "exact",
		packagepolicy.PolicyVersionsRanges:      "range",
	}
	name, ok := names[capability]
	if !ok {
		t.Fatalf("%s: no frontend name for version capability %d", definition.Name, capability)
	}
	return &name
}

func marshalTS(t *testing.T, value any) string {
	t.Helper()
	encoded, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	return string(encoded)
}
