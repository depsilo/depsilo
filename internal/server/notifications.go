package server

import (
	"fmt"

	"depsilo/internal/cache"
	"depsilo/internal/db"
	"depsilo/internal/digest"
	"depsilo/internal/notify"
	"depsilo/internal/quarantine"
)

// quarantineNotification is the webhook event of a refused artifact. Malware
// blocks page at critical severity: someone in the org just tried to install
// known malware. Age quarantines stay warnings: a too-young version is an
// inconvenience.
func quarantineNotification(ev db.QuarantineEvent) notify.Event {
	if ev.Action == quarantine.ActionMalwareBlocked {
		return notify.Event{
			Type:      notify.EventMalwareBlocked,
			Severity:  "critical",
			Title:     fmt.Sprintf("MALWARE blocked: %s %s on %s", ev.Package, ev.Version, ev.Ecosystem),
			Message:   "Known-malicious package version refused (OSV malicious-packages dataset).",
			Detail:    ev.Reason,
			Timestamp: ev.CreatedAt,
		}
	}
	// The age counts from the publish time or, for Docker, from when Depsilo
	// first saw the image; the reason says which. Zero means unknown.
	message := fmt.Sprintf("Release age %s is below the configured minimum of %s.",
		formatSeconds(ev.AgeAtCall), formatSeconds(ev.Threshold))
	if ev.AgeAtCall == 0 {
		message = fmt.Sprintf("Release age is unknown, and a minimum of %s is configured.", formatSeconds(ev.Threshold))
	}
	return notify.Event{
		Type:      notify.EventQuarantineBlocked,
		Severity:  "warning",
		Title:     fmt.Sprintf("Quarantine: %s %s on %s blocked", ev.Package, ev.Version, ev.Ecosystem),
		Message:   message,
		Detail:    ev.Reason,
		Timestamp: ev.CreatedAt,
	}
}

// tamperNotification is the webhook event of an artifact whose bytes changed
// upstream. It is critical: a registry swapping bytes under a version is a
// compromise signal.
func tamperNotification(ev db.QuarantineEvent) notify.Event {
	return notify.Event{
		Type:      notify.EventTamperDetected,
		Severity:  "critical",
		Title:     fmt.Sprintf("Tamper: %s %s on %s changed upstream", ev.Package, ev.Version, ev.Ecosystem),
		Message:   "An immutable artifact fetched again after eviction or purge differs from its first-seen bytes. The changed bytes were cached; the first-seen hash stays the baseline.",
		Detail:    ev.Reason,
		Timestamp: ev.CreatedAt,
	}
}

// integrityNotification is the webhook event of a digest mismatch. Bytes that
// fail a digest their key, metadata or response declared are critical; a
// stored object that no longer matches its recorded hash is a warning
// (storage corruption, refilled automatically).
func integrityNotification(ev db.QuarantineEvent, mismatch cache.IntegrityMismatch) notify.Event {
	severity, title := "critical", fmt.Sprintf("Integrity: %s download did not match its declared digest", mismatch.AdapterType)
	message := "The downloaded bytes were delivered to the client, which verifies them itself, but were not cached."
	if mismatch.Source == digest.SourceStored {
		severity, title = "warning", fmt.Sprintf("Integrity: a cached %s object was corrupt", mismatch.AdapterType)
		message = "A stored object no longer matched the hash recorded when it was written. It was removed and will be fetched again."
	}
	return notify.Event{
		Type:      notify.EventIntegrityMismatch,
		Severity:  severity,
		Title:     title,
		Message:   message,
		Detail:    ev.Reason,
		Timestamp: ev.CreatedAt,
	}
}

// formatSeconds renders a seconds-count as a coarse human duration —
// "3d 2h" / "12h" / "30m" / "45s" — for inclusion in webhook
// payloads. The Notifier consumers (Slack / DingTalk / WeCom /
// Feishu) all render plain text in their card bodies so we choose
// a format that reads cleanly there rather than the more precise
// time.Duration default which surfaces as e.g. "264h12m30s".
func formatSeconds(secs int64) string {
	if secs <= 0 {
		return "0s"
	}
	days := secs / 86400
	hours := (secs % 86400) / 3600
	minutes := (secs % 3600) / 60
	switch {
	case days > 0 && hours > 0:
		return fmt.Sprintf("%dd %dh", days, hours)
	case days > 0:
		return fmt.Sprintf("%dd", days)
	case hours > 0 && minutes > 0:
		return fmt.Sprintf("%dh %dm", hours, minutes)
	case hours > 0:
		return fmt.Sprintf("%dh", hours)
	case minutes > 0:
		return fmt.Sprintf("%dm", minutes)
	default:
		return fmt.Sprintf("%ds", secs)
	}
}
