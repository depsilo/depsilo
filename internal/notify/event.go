package notify

import "time"

// Event types that can trigger a notification.
const (
	EventUpstreamDown = "upstream_down"
	// EventQuarantineBlocked fires when the minimum-release-age policy
	// refuses to serve a package. The webhook payload includes the
	// (ecosystem, package, version) triple plus the observed age and
	// configured threshold so the receiving channel can route the
	// alert to whoever owns the affected build pipeline. See
	// docs/DIRECTION.md §Task 1 and ADR-0003.
	EventQuarantineBlocked = "quarantine_blocked"
	// EventMalwareBlocked fires when the known-malicious blocklist
	// refuses to serve a version (451 MALICIOUS_BLOCKED). Severity is
	// always critical — someone in the org just tried to install
	// known malware, which is exactly the page-a-human moment. See
	// docs/DIRECTION.md §Task 2.
	EventMalwareBlocked = "malware_blocked"
	// EventTamperDetected fires when an immutable artifact fetched again
	// after eviction or purge differs from its first-seen bytes, once per
	// new hash. Severity critical — a registry silently swapping bytes is a
	// supply-chain compromise signal. See docs/DIRECTION.md §T1 tamper
	// detection.
	EventTamperDetected = "tamper_detected"
	// EventIntegrityMismatch fires when downloaded bytes do not match the
	// digest their key, metadata or response declared (critical), or when a
	// stored object no longer matches its recorded hash (warning).
	EventIntegrityMismatch = "integrity_mismatch"
)

// Event represents a notification-worthy occurrence in Depsilo.
type Event struct {
	Type      string    `json:"type"`
	Severity  string    `json:"severity"` // critical | warning | info
	Title     string    `json:"title"`
	Message   string    `json:"message"`
	Detail    string    `json:"detail,omitempty"`
	Timestamp time.Time `json:"timestamp"`
}
