package quarantine

import (
	"maps"
	"strings"
	"testing"
	"time"
)

func TestMinimumReleaseAgeBoundEcosystemAcceptsPositiveThreshold(t *testing.T) {
	bound := func(ecosystem string) bool { return ecosystem == "npm" }
	policy, err := NewPolicyWithProvenance(Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"npm": "168h"},
	}, bound)
	if err != nil {
		t.Fatalf("NewPolicyWithProvenance(bound npm): %v", err)
	}
	if got := policy.Threshold("npm"); got != 168*time.Hour {
		t.Fatalf("Threshold(npm) = %v, want 168h", got)
	}
	if !policy.SourceProvenanceBound("npm") || policy.SourceProvenanceBound("pypi") {
		t.Fatalf("bound predicate not scoped to npm: npm=%v pypi=%v",
			policy.SourceProvenanceBound("npm"), policy.SourceProvenanceBound("pypi"))
	}
	if !policy.HasActiveThresholds() {
		t.Fatal("bound policy reported no active thresholds")
	}

	_, err = NewPolicyWithProvenance(Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"pypi": "72h"},
	}, bound)
	if err == nil || !strings.Contains(err.Error(), "pypi") {
		t.Fatalf("unbound pypi threshold error = %v, want ecosystem-specific rejection", err)
	}
}

func TestMinimumReleaseAgeCapabilityProfile(t *testing.T) {
	policy, err := NewPolicy(Config{MinReleaseAgeEnabled: true})
	if err != nil {
		t.Fatalf("NewPolicy(enabled): %v", err)
	}

	for _, ecosystem := range []string{
		"pypi", "npm", "go", "cargo", "maven", "rubygems", "composer",
		"nuget", "conda", "cran", "helm", "alpine", "docker",
		"huggingface", "apt", "unknown-future",
	} {
		if got := policy.Threshold(ecosystem); got != 0 {
			t.Errorf("Threshold(%q) = %v, want safe zero", ecosystem, got)
		}
	}
	if policy.HasActiveThresholds() {
		t.Fatal("production policy reported an active source-unbound threshold")
	}
}

func TestMinimumReleaseAgeRejectsUnsupportedPositiveThresholdWhenEnabled(t *testing.T) {
	for _, ecosystem := range []string{"npm", "cargo", "composer", "nuget", "pypi", "maven", "huggingface", "unknown-future"} {
		t.Run(ecosystem, func(t *testing.T) {
			_, err := NewPolicy(Config{
				MinReleaseAgeEnabled: true,
				MinReleaseAge:        map[string]string{ecosystem: "1d"},
			})
			if err == nil {
				t.Fatal("NewPolicy accepted a positive threshold without a trustworthy artifact-to-release identity seam")
			}
			if !strings.Contains(err.Error(), ecosystem) {
				t.Fatalf("NewPolicy error = %q, want ecosystem-specific error", err)
			}
			want := "not supported"
			if approximateCapable(ecosystem) {
				want = "approximate"
			}
			if !strings.Contains(err.Error(), want) {
				t.Fatalf("NewPolicy error = %q, want %q guidance", err, want)
			}
		})
	}
}

func TestMinimumReleaseAgeApproximateSourceRequiresAcknowledgement(t *testing.T) {
	for _, ecosystem := range []string{"conda", "cran", "maven", "alpine"} {
		t.Run(ecosystem, func(t *testing.T) {
			_, err := NewPolicyWithProvenance(Config{
				MinReleaseAgeEnabled: true,
				MinReleaseAge:        map[string]string{ecosystem: "72h"},
			}, nil)
			if err == nil || !strings.Contains(err.Error(), "approximate") {
				t.Fatalf("unacknowledged %s threshold error = %v, want approximate guidance", ecosystem, err)
			}

			policy, err := NewPolicyWithProvenance(Config{
				MinReleaseAgeEnabled: true,
				MinReleaseAge:        map[string]string{ecosystem: "72h"},
				ApproximateSources:   []string{ecosystem},
			}, nil)
			if err != nil {
				t.Fatalf("NewPolicyWithProvenance(acknowledged %s): %v", ecosystem, err)
			}
			if got := policy.Threshold(ecosystem); got != 72*time.Hour {
				t.Fatalf("Threshold(%s) = %v, want 72h", ecosystem, got)
			}
			if !policy.SourceProvenanceBound(ecosystem) || !policy.ApproximateProvenance(ecosystem) {
				t.Fatalf("%s bound=%v approximate=%v, want both true",
					ecosystem, policy.SourceProvenanceBound(ecosystem), policy.ApproximateProvenance(ecosystem))
			}
			if policy.ApproximateProvenance("npm") {
				t.Fatal("npm reported as approximate provenance")
			}
		})
	}
}

func TestMinimumReleaseAgeAcknowledgedUnsupportedEcosystemIsRejected(t *testing.T) {
	// Docker is not approximate-capable: its registries expose no usable
	// Last-Modified, so listing it in approximate_sources must not make a
	// positive threshold safe and the error must point at the real alternative.
	for _, ecosystem := range []string{"docker"} {
		_, err := NewPolicyWithProvenance(Config{
			MinReleaseAgeEnabled: true,
			MinReleaseAge:        map[string]string{ecosystem: "72h"},
			ApproximateSources:   []string{ecosystem},
		}, nil)
		if err == nil {
			t.Fatalf("acknowledged %s threshold was accepted", ecosystem)
		}
		if !strings.Contains(err.Error(), "cannot use approximate_sources") ||
			!strings.Contains(err.Error(), "observation_sources") {
			t.Fatalf("acknowledged %s error = %v, want actionable guidance", ecosystem, err)
		}
	}

	policy, err := NewPolicyWithProvenance(Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"docker": "0"},
		ApproximateSources:   []string{"docker"},
	}, nil)
	if err != nil {
		t.Fatalf("NewPolicyWithProvenance(zero docker threshold): %v", err)
	}
	if policy.SourceProvenanceBound("docker") || policy.ApproximateProvenance("docker") {
		t.Fatalf("docker bound=%v approximate=%v, want both false",
			policy.SourceProvenanceBound("docker"), policy.ApproximateProvenance("docker"))
	}
}

func TestMinimumReleaseAgeObservationSourceRequiresAcknowledgement(t *testing.T) {
	_, err := NewPolicyWithProvenance(Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"docker": "72h"},
	}, nil)
	if err == nil || !strings.Contains(err.Error(), "first-observation") {
		t.Fatalf("unacknowledged docker threshold error = %v, want first-observation guidance", err)
	}

	policy, err := NewPolicyWithProvenance(Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"docker": "72h"},
		ObservationSources:   []string{"docker"},
	}, nil)
	if err != nil {
		t.Fatalf("NewPolicyWithProvenance(acknowledged docker): %v", err)
	}
	if got := policy.Threshold("docker"); got != 72*time.Hour {
		t.Fatalf("Threshold(docker) = %v, want 72h", got)
	}
	if !policy.SourceProvenanceBound("docker") || !policy.ObservationProvenance("docker") {
		t.Fatalf("docker bound=%v observed=%v, want both true",
			policy.SourceProvenanceBound("docker"), policy.ObservationProvenance("docker"))
	}
	if policy.ApproximateProvenance("docker") {
		t.Fatal("docker reported as approximate Last-Modified provenance")
	}

	// Listing an ecosystem whose adapter records no observations must not arm
	// its threshold.
	_, err = NewPolicyWithProvenance(Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"go": "72h"},
		ObservationSources:   []string{"go"},
	}, nil)
	if err == nil || !strings.Contains(err.Error(), "observation_sources does not enable it") {
		t.Fatalf("acknowledged go threshold error = %v, want observation_sources guidance", err)
	}
}

func TestMinimumReleaseAgeDisabledIgnoresUnsupportedTable(t *testing.T) {
	policy, err := NewPolicy(Config{
		MinReleaseAgeEnabled: false,
		MinReleaseAge:        map[string]string{"pypi": "3d", "maven": "3d"},
	})
	if err != nil {
		t.Fatalf("NewPolicy(disabled table): %v", err)
	}
	if got := policy.Threshold("pypi"); got != 0 {
		t.Fatalf("disabled policy threshold = %v, want zero", got)
	}
}

func TestMinimumReleaseAgeDefaultNeverEnablesUnknownEcosystem(t *testing.T) {
	_, err := NewPolicy(Config{MinReleaseAgeEnabled: true, MinReleaseAge: map[string]string{"default": "1d"}})
	if err == nil || !strings.Contains(err.Error(), "source provenance") {
		t.Fatalf("NewPolicy(default threshold) error = %v, want source-provenance rejection", err)
	}
}

// Each ecosystem's evidence is listed here independently of the catalog that
// the policy derives it from.
func TestMinimumReleaseAgeEvidenceNeedingAcknowledgement(t *testing.T) {
	approximate := map[string]bool{"conda": true, "cran": true, "maven": true, "alpine": true, "helm": true}
	observed := map[string]bool{"docker": true}
	for _, ecosystem := range []string{
		"pypi", "npm", "go", "cargo", "maven", "rubygems", "composer",
		"nuget", "conda", "cran", "helm", "alpine", "docker",
		"huggingface", "apt", "unknown-future", "",
	} {
		if got := approximateCapable(ecosystem); got != approximate[ecosystem] {
			t.Errorf("approximateCapable(%q) = %t, want %t", ecosystem, got, approximate[ecosystem])
		}
		if got := observationCapable(ecosystem); got != observed[ecosystem] {
			t.Errorf("observationCapable(%q) = %t, want %t", ecosystem, got, observed[ecosystem])
		}
	}
}

func TestDefaultThresholdsAreZeroForEveryEcosystem(t *testing.T) {
	want := map[string]time.Duration{
		"pypi": 0, "npm": 0, "go": 0, "cargo": 0, "maven": 0, "rubygems": 0,
		"composer": 0, "nuget": 0, "conda": 0, "cran": 0, "helm": 0,
		"alpine": 0, "docker": 0, "huggingface": 0, "apt": 0,
	}
	if got := DefaultThresholds(); !maps.Equal(got, want) {
		t.Fatalf("DefaultThresholds() = %v, want %v", got, want)
	}
}
