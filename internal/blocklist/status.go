package blocklist

import (
	"context"
	"time"

	"depsilo/internal/db"
)

// Ecosystem states the status reports.
const (
	// StateNotServed: this instance does not serve the ecosystem.
	StateNotServed = "not_served"
	// StateWaiting: no data yet; it downloads on first use or Sync now.
	StateWaiting = "waiting"
	// StateImporting: the first import, or a new stream of the archive's
	// block, is in progress.
	StateImporting = "importing"
	// StateCurrent: the data is imported and the last check succeeded.
	StateCurrent = "current"
	// StateFailing: the last attempt failed; the last data keeps blocking.
	StateFailing = "failing"
	// StateOffline: isolated mode; checks use the data as last synced.
	StateOffline = "offline"
)

// Progress is an ecosystem's work in flight.
type Progress struct {
	Phase string
	Done  int64
	Total int64
}

// EcosystemStatus is one dataset ecosystem's sync state.
type EcosystemStatus struct {
	Ecosystem     string
	State         string
	Layout        string
	Entries       int64
	Advisories    int64
	ActivatedAt   *time.Time
	ImportedAt    *time.Time
	DataAsOf      *time.Time
	CheckedAt     *time.Time
	LastFullAt    *time.Time
	NextCheckAt   *time.Time
	LastError     string
	ErrorKind     string
	HTTPStatus    int
	HeldDeletions int64
	BytesLastRun  int64
	BytesTotal    int64
	Progress      *Progress
}

// EcosystemStatuses reports every dataset ecosystem in SyncedEcosystems
// order, from the persisted state: not_served outside served, offline in
// isolated mode.
func (s *Store) EcosystemStatuses(ctx context.Context, served []string, offline bool) ([]EcosystemStatus, error) {
	states, err := s.FeedStates(ctx)
	if err != nil {
		return nil, err
	}
	entries, _, err := s.EntryCounts(ctx)
	if err != nil {
		return nil, err
	}
	advisories, err := s.AdvisoryCounts(ctx)
	if err != nil {
		return nil, err
	}
	servedSet := make(map[string]bool, len(served))
	for _, ecosystem := range served {
		servedSet[ecosystem] = true
	}
	out := make([]EcosystemStatus, 0, len(SyncedEcosystems()))
	for _, ecosystem := range SyncedEcosystems() {
		st := states[ecosystem]
		status := EcosystemStatus{
			Ecosystem: ecosystem, Layout: st.Layout,
			Entries: entries[ecosystem], Advisories: advisories[ecosystem],
			ActivatedAt: st.ActivatedAt, ImportedAt: st.ImportedAt, DataAsOf: st.DataAsOf,
			CheckedAt: st.CheckedAt, LastFullAt: st.LastFullAt, NextCheckAt: st.NextCheckAt,
			LastError: st.LastError, ErrorKind: st.ErrorKind, HTTPStatus: st.HTTPStatus,
			HeldDeletions: st.HeldDeletions, BytesLastRun: st.BytesLastRun, BytesTotal: st.BytesTotal,
		}
		if status.Layout == "" {
			status.Layout = layoutFull
		}
		if status.LastFullAt != nil && status.LastFullAt.Equal(fullCheckForced) {
			status.LastFullAt = nil
		}
		status.State = ecosystemState(st, servedSet[ecosystem], offline)
		if status.State != StateCurrent && status.State != StateFailing && status.State != StateImporting {
			status.NextCheckAt = nil
		}
		out = append(out, status)
	}
	return out, nil
}

// ecosystemState derives the reported state from the persisted one.
func ecosystemState(st db.BlocklistFeed, served, offline bool) string {
	switch {
	case offline:
		return StateOffline
	case !served:
		return StateNotServed
	case st.LastError != "":
		return StateFailing
	case st.BulkState != "" && st.ActivatedAt != nil:
		return StateImporting
	case st.ImportedAt == nil:
		return StateWaiting
	}
	return StateCurrent
}
