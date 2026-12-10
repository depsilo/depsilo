package blocklist

import (
	"time"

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
