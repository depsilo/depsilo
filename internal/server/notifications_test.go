package server

import (
	"testing"
	"time"

	"depsilo/internal/cache"
	"depsilo/internal/db"
	"depsilo/internal/digest"
	"depsilo/internal/notify"
	"depsilo/internal/quarantine"
)

func TestSupplyChainNotifications(t *testing.T) {
	at := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	event := func(action string) db.QuarantineEvent {
		return db.QuarantineEvent{
			Ecosystem: "npm", Package: "demo", Version: "1.0.0", Action: action, Reason: "the reason",
			AgeAtCall: 2 * 3600, Threshold: 7 * 86400, CreatedAt: at,
		}
	}
	for _, test := range []struct {
		name string
		got  notify.Event
		want notify.Event
	}{
		{
			name: "malware",
			got:  quarantineNotification(event(quarantine.ActionMalwareBlocked)),
			want: notify.Event{
				Type: notify.EventMalwareBlocked, Severity: "critical",
				Title:   "MALWARE blocked: demo 1.0.0 on npm",
				Message: "Known-malicious package version refused (OSV malicious-packages dataset).",
			},
		},
		{
			name: "release age",
			got:  quarantineNotification(event(quarantine.ActionBlocked)),
			want: notify.Event{
				Type: notify.EventQuarantineBlocked, Severity: "warning",
				Title:   "Quarantine: demo 1.0.0 on npm blocked",
				Message: "Release age 2h is below the configured minimum of 7d.",
			},
		},
		{
			name: "unknown release age",
			got: func() notify.Event {
				ev := event(quarantine.ActionBlocked)
				ev.AgeAtCall = 0
				return quarantineNotification(ev)
			}(),
			want: notify.Event{
				Type: notify.EventQuarantineBlocked, Severity: "warning",
				Title:   "Quarantine: demo 1.0.0 on npm blocked",
				Message: "Release age is unknown, and a minimum of 7d is configured.",
			},
		},
		{
			name: "tamper",
			got:  tamperNotification(event("")),
			want: notify.Event{
				Type: notify.EventTamperDetected, Severity: "critical",
				Title:   "Tamper: demo 1.0.0 on npm changed upstream",
				Message: "An immutable artifact fetched again after eviction or purge differs from its first-seen bytes. The changed bytes were cached; the first-seen hash stays the baseline.",
			},
		},
		{
			name: "download integrity",
			got:  integrityNotification(event(""), cache.IntegrityMismatch{AdapterType: "npm", Source: digest.SourceMetadata}),
			want: notify.Event{
				Type: notify.EventIntegrityMismatch, Severity: "critical",
				Title:   "Integrity: npm download did not match its declared digest",
				Message: "The downloaded bytes were delivered to the client, which verifies them itself, but were not cached.",
			},
		},
		{
			name: "stored integrity",
			got:  integrityNotification(event(""), cache.IntegrityMismatch{AdapterType: "npm", Source: digest.SourceStored}),
			want: notify.Event{
				Type: notify.EventIntegrityMismatch, Severity: "warning",
				Title:   "Integrity: a cached npm object was corrupt",
				Message: "A stored object no longer matched the hash recorded when it was written. It was removed and will be fetched again.",
			},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			test.want.Detail, test.want.Timestamp = "the reason", at
			if test.got != test.want {
				t.Fatalf("notification = %+v, want %+v", test.got, test.want)
			}
		})
	}
}

func TestFormatSeconds(t *testing.T) {
	for seconds, want := range map[int64]string{
		-1:                      "0s",
		0:                       "0s",
		45:                      "45s",
		30*60 + 5:               "30m",
		12 * 3600:               "12h",
		12*3600 + 30*60:         "12h 30m",
		3 * 86400:               "3d",
		3*86400 + 30*60:         "3d",
		3*86400 + 2*3600:        "3d 2h",
		11*86400 + 23*3600 + 59: "11d 23h",
	} {
		if got := formatSeconds(seconds); got != want {
			t.Errorf("formatSeconds(%d) = %q, want %q", seconds, got, want)
		}
	}
}
