package blocklist

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"go.uber.org/zap"

	"depsilo/internal/db"
)

// Outcomes of one advisory version, recorded in the ledger.
const (
	// outcomeImported yields one or more rows.
	outcomeImported = "imported"
	// outcomeWithdrawn is the dataset retracting the advisory: no rows.
	outcomeWithdrawn = "withdrawn"
	// outcomeUnmatched has no section for this ecosystem, or bounded ranges
	// without a version list only: no rows.
	outcomeUnmatched = "unmatched"
	// outcomeInvalid names a package or version this ecosystem's dialect
	// rejects: no rows, and counted in the malformed summary.
	outcomeInvalid = "invalid"
)

// advisory is one version of one MAL advisory and the rows it yields for one
// ecosystem.
type advisory struct {
	ID       string
	Modified time.Time
	Outcome  string
	Rows     []db.MaliciousPackage
}

// The ledger stores versions in Unix nanoseconds, which cover these years.
var (
	earliestModified = time.Unix(0, 0).UTC()
	latestModified   = time.Date(2262, 1, 1, 0, 0, 0, 0, time.UTC)
)

// errUndecodable marks a record that is not a usable OSV document: its JSON
// does not decode, or it lacks an id or a modified time. Nothing about it is
// recorded, so a later copy is fetched again.
var errUndecodable = errors.New("not a usable OSV record")

// osvAdvisory is the narrow slice of the OSV schema the importer
// needs. https://ossf.github.io/osv-schema/
type osvAdvisory struct {
	ID        string     `json:"id"`
	Summary   string     `json:"summary"`
	Aliases   []string   `json:"aliases"`
	Modified  time.Time  `json:"modified"`
	Withdrawn *time.Time `json:"withdrawn"`
	Affected  []struct {
		Package struct {
			Ecosystem string `json:"ecosystem"`
			Name      string `json:"name"`
		} `json:"package"`
		Versions []string   `json:"versions"`
		Ranges   []osvRange `json:"ranges"`
	} `json:"affected"`
}

type osvRange struct {
	Type   string `json:"type"`
	Events []struct {
		Introduced   string `json:"introduced"`
		Fixed        string `json:"fixed"`
		LastAffected string `json:"last_affected"`
	} `json:"events"`
}

// parseAdvisory converts one MAL advisory into rows for the given ecosystem.
// One advisory can affect several packages (typosquat campaigns); each
// affected package becomes its own row.
//
// A record that is not a usable OSV document returns errUndecodable. A record
// that names a package or version the ecosystem's dialect rejects returns
// outcome invalid, with its ID and Modified set and no rows, together with an
// error that describes it: the caller records that version and counts it in
// the malformed summary.
func parseAdvisory(r io.Reader, eco, osvName string) (advisory, error) {
	var doc osvAdvisory
	if err := json.NewDecoder(r).Decode(&doc); err != nil {
		return advisory{}, fmt.Errorf("%w: %v", errUndecodable, err)
	}
	if doc.ID == "" || doc.Modified.Before(earliestModified) || !doc.Modified.Before(latestModified) {
		return advisory{}, fmt.Errorf("%w: missing id or modified time", errUndecodable)
	}
	adv := advisory{ID: doc.ID, Modified: doc.Modified.UTC()}

	// A withdrawn advisory is the dataset itself saying "false
	// positive, disregard" — importing it as an active block would
	// hard-451 a vindicated package (v0.8.0 review finding: a
	// withdrawn fastapi advisory exists in the live dataset).
	if doc.Withdrawn != nil && !doc.Withdrawn.IsZero() {
		adv.Outcome = outcomeWithdrawn
		return adv, nil
	}

	summary := doc.Summary
	if len(summary) > 500 {
		summary = summary[:500]
	}
	aliases := strings.Join(doc.Aliases, ",")
	if len(aliases) > 500 {
		aliases = aliases[:500]
	}

	var rows []db.MaliciousPackage
	for _, aff := range doc.Affected {
		// The per-ecosystem archive should only contain its own
		// entries, but one advisory can span ecosystems — keep only
		// the sections for the archive we're importing. OSV ecosystem
		// values can carry suffixes ("Maven:https://…"), so match on
		// the base token.
		affEco := aff.Package.Ecosystem
		if i := strings.IndexByte(affEco, ':'); i >= 0 {
			affEco = affEco[:i]
		}
		if !strings.EqualFold(affEco, osvName) {
			continue
		}

		var versions string // empty = every version is malicious
		switch {
		case len(aff.Versions) > 0 && !coversAllVersions(aff.Ranges):
			normalizedVersions := make([]string, 0, len(aff.Versions))
			for _, version := range aff.Versions {
				normalized, err := normalizeVersionStrict(eco, version)
				if err != nil {
					adv.Outcome = outcomeInvalid
					return adv, fmt.Errorf("advisory %s package %q has invalid %s version %q: %w", doc.ID, aff.Package.Name, eco, version, err)
				}
				normalizedVersions = append(normalizedVersions, normalized)
			}
			b, err := json.Marshal(normalizedVersions)
			if err != nil {
				adv.Outcome = outcomeInvalid
				return adv, err
			}
			versions = string(b)
		case coversAllVersions(aff.Ranges):
			versions = ""
		default:
			// Bounded range (a fixed / last_affected event) with no
			// explicit version enumeration. Without semver-range
			// evaluation (out of scope) we cannot tell which versions
			// are affected — and treating the row as all-versions
			// hard-blocks packages that were compromised and FIXED
			// (v0.8.0 review found real casualties in the live npm
			// dataset: fsevents, @solana/web3.js). Skipping is the
			// safe direction; the compromised window is years past
			// the min-release-age horizon anyway.
			zap.L().Debug("blocklist: skipping bounded-range advisory without version list",
				zap.String("id", doc.ID), zap.String("package", aff.Package.Name))
			continue
		}

		packageName, err := normalizeNameStrict(eco, aff.Package.Name)
		if err != nil {
			adv.Outcome = outcomeInvalid
			return adv, fmt.Errorf("advisory %s has invalid %s package identity %q: %w", doc.ID, eco, aff.Package.Name, err)
		}
		rows = append(rows, db.MaliciousPackage{
			SourceID:  doc.ID,
			Ecosystem: eco,
			Package:   packageName,
			Versions:  versions,
			Aliases:   aliases,
			Summary:   summary,
		})
	}
	adv.Rows = rows
	adv.Outcome = outcomeUnmatched
	if len(rows) > 0 {
		adv.Outcome = outcomeImported
	}
	return adv, nil
}

// coversAllVersions reports whether any range says "introduced at 0,
// never bounded" — the dataset's idiom for "the package itself is the
// attack, every version counts." A fixed OR last_affected event bounds
// the range (the advisory itself says later versions are clean), so
// bounded ranges never count as all-versions.
func coversAllVersions(ranges []osvRange) bool {
	for _, r := range ranges {
		introducedZero := false
		bounded := false
		for _, e := range r.Events {
			if e.Introduced == "0" {
				introducedZero = true
			}
			if e.Fixed != "" || e.LastAffected != "" {
				bounded = true
			}
		}
		if introducedZero && !bounded {
			return true
		}
	}
	return false
}
