package blocklist

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestParseAdvisoryNormalizesExplicitVersionsWithDialect(t *testing.T) {
	t.Parallel()

	document := `{
		"id":"MAL-NUGET-DIALECT",
		"summary":"test",
		"modified":"2026-12-10T00:45:06.608055124Z",
		"affected":[{
			"package":{"ecosystem":"NuGet","name":"Example.Client"},
			"versions":["01.0.0.0-Alpha+build.7"]
		}]
	}`
	adv, err := parseAdvisory(strings.NewReader(document), "nuget", "NuGet")
	if err != nil {
		t.Fatal(err)
	}
	if adv.ID != "MAL-NUGET-DIALECT" || adv.Outcome != outcomeImported ||
		!adv.Modified.Equal(time.Date(2026, 12, 10, 0, 45, 6, 608055124, time.UTC)) {
		t.Fatalf("advisory = %+v", adv)
	}
	if len(adv.Rows) != 1 || adv.Rows[0].Package != "example.client" || adv.Rows[0].Versions != `["1.0.0-alpha"]` {
		t.Fatalf("normalized advisory rows = %#v", adv.Rows)
	}
}

func TestParseAdvisoryRejectsInvalidExplicitVersion(t *testing.T) {
	t.Parallel()

	document := `{
		"id":"MAL-NUGET-BAD",
		"summary":"test",
		"modified":"2026-07-01T00:00:00Z",
		"affected":[{
			"package":{"ecosystem":"NuGet","name":"Example.Client"},
			"versions":["1..0"]
		}]
	}`
	adv, err := parseAdvisory(strings.NewReader(document), "nuget", "NuGet")
	if err == nil || len(adv.Rows) != 0 || !strings.Contains(err.Error(), "invalid nuget version") {
		t.Fatalf("invalid advisory = %+v err %v", adv, err)
	}
	// The version is recorded as invalid, so the same copy is not fetched
	// again; a later version is.
	if adv.Outcome != outcomeInvalid || adv.ID != "MAL-NUGET-BAD" || adv.Modified.IsZero() {
		t.Fatalf("invalid advisory = %+v, want its id and version with outcome invalid", adv)
	}
}

func TestParseAdvisoryOutcomes(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		document string
		outcome  string
		rows     int
	}{
		"all versions": {document: malAllVersions, outcome: outcomeImported, rows: 1},
		"withdrawn":    {document: malWithdrawn, outcome: outcomeWithdrawn},
		"bounded only": {document: malBoundedFixed, outcome: outcomeUnmatched},
		"another ecosystem": {document: `{"id":"MAL-X","modified":"2026-07-01T00:00:00Z",
			"affected":[{"package":{"ecosystem":"PyPI","name":"x"},"ranges":[{"type":"ECOSYSTEM","events":[{"introduced":"0"}]}]}]}`, outcome: outcomeUnmatched},
	} {
		adv, err := parseAdvisory(strings.NewReader(test.document), "npm", "npm")
		if err != nil || adv.Outcome != test.outcome || len(adv.Rows) != test.rows {
			t.Errorf("%s: advisory = %+v, %v; want %s with %d rows", name, adv, err, test.outcome, test.rows)
		}
	}
	for name, document := range map[string]string{
		"not json":    `{not json`,
		"no id":       `{"modified":"2026-07-01T00:00:00Z"}`,
		"no modified": `{"id":"MAL-1"}`,
	} {
		if _, err := parseAdvisory(strings.NewReader(document), "npm", "npm"); !errors.Is(err, errUndecodable) {
			t.Errorf("%s: error = %v, want errUndecodable", name, err)
		}
	}
}
